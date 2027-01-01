/** Phone side of the protocol: talks to one paired computer through Blocks. */
import { TaskClient, textPart, type TaskSession } from '@blocks-network/sdk';
import {
  type AgentInfo,
  ATTACHMENT_PIECE,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResult,
  decodePairingCode,
  deriveDeviceKey,
  fromBase64Url,
  generateKeyPair,
  HOLD_MS,
  type Progress,
  RECEIVED,
  randomId,
  ReplyOpener,
  type SealedEvent,
  type SessionInfo,
  sealRequest,
  toBase64Url,
} from '@phone-to-agent/protocol';

/** Everything needed to reach a paired computer. Secret. */
export interface Credentials {
  agentName: string;
  apiKey: string;
  deviceId: string;
  /** base64url device key. */
  key: string;
}

/** Identifies a running request, so it can be picked up again after the app was closed. */
export interface PendingRequest {
  taskId: string;
  requestId: string;
  /** Opens the reply, and nothing else. Secret until then. */
  secretKey: string;
}

export class OfflineError extends Error {
  constructor() {
    super('The computer is not responding. Check that it is awake and "phone-to-agent start" is running.');
    this.name = 'OfflineError';
  }
}

export class StoppedError extends Error {
  constructor() {
    super('Stopped.');
    this.name = 'StoppedError';
  }
}

/** The request goes on, but this call no longer waits for it. */
export class DetachedError extends Error {
  constructor() {
    super('Continues in the background.');
    this.name = 'DetachedError';
  }
}

export interface ChatOptions {
  agentId: string;
  text: string;
  conversationId?: string;
  /** Instead, for messages before the first reply: an id of the app's choice, from `randomId`. */
  newConversationId?: string;
  /** Continues a session that was started on the computer. */
  sessionId?: string;
  /** Ids from `attach`. */
  attachments?: string[];
  /** Stops the agent. */
  signal?: AbortSignal;
  /** Drops the live connection but lets the agent go on. Takes effect once the computer has the message. */
  detach?: AbortSignal;
  onEvent?: (event: BridgeEvent) => void;
  onSent?: (pending: PendingRequest) => void;
  /** The computer has the message. One that is sent after this runs after it. */
  onReceived?: () => void;
}

type Success<Op> = Extract<BridgeResult, { ok: true; op: Op }>;
type Failure = Extract<BridgeResult, { ok: false }>;
export type ChatResult = Success<'chat'> | Failure;

const UPLOADS = 3;
const OFFLINE_AFTER_MS = 40_000;
/** How much later than promised an answer may arrive. */
const LATE_MS = 15_000;
/** Older one-time keys are used first, and the computer drops very old ones. */
const MAX_ONE_TIME_KEYS = 10;
/** Must be well below the time for which the computer remembers requests. */
const RESEND_WITHIN_MS = 60_000;

/**
 * Blocks lets web pages use an API key, but not trade it for a short-lived token as the SDK
 * normally does. So in a browser the key itself serves as the token.
 */
function blocksLogin(apiKey: string) {
  const isWebPage = typeof document !== 'undefined';
  return isWebPage ? { tokenProvider: async () => ({ token: apiKey, expiresIn: 24 * 60 * 60 }) } : { apiKey };
}

export class Connection {
  private readonly credentials: Credentials;
  private readonly key: Uint8Array;
  private client: Promise<TaskClient> | undefined;
  /** The computer's public keys for the next messages. Kept in memory only, so none is used twice. */
  private oneTimeKeys: string[] = [];
  private fetchingInfo: Promise<Success<'info'>> | undefined;

  constructor(credentials: Credentials) {
    this.credentials = credentials;
    this.key = fromBase64Url(credentials.key);
  }

  /** Also fetches keys. Requests that need some at the same time share it. */
  info(): Promise<Success<'info'>> {
    this.fetchingInfo ??= this.request({ op: 'info' })
      .then((result) => this.expect('info', result))
      .finally(() => (this.fetchingInfo = undefined));
    return this.fetchingInfo;
  }

  async claim(publicKey: string, deviceName: string): Promise<Success<'claim'>> {
    return this.expect('claim', await this.request({ op: 'claim', publicKey, deviceName }));
  }

  async unpair(): Promise<void> {
    this.expect('unpair', await this.request({ op: 'unpair' }));
  }

  /** Sessions that were started on the computer, and codes of other computers to pair with. */
  async sessions(): Promise<{ sessions: SessionInfo[]; invitations?: string[] }> {
    return this.expect('sessions', await this.request({ op: 'sessions' }));
  }

  async finishInvitation(deviceId: string): Promise<void> {
    this.expect('invitation-done', await this.request({ op: 'invitation-done', deviceId }));
  }

  /**
   * The latest messages of such a session, unless nothing changed since `known`. With `seen`, the `version` of an
   * earlier answer, the computer answers once there is news. Aborting stops waiting, with a `DetachedError`.
   */
  async history(agentId: string, sessionId: string, known?: number, seen?: string, signal?: AbortSignal): Promise<Success<'history'>> {
    const detach = new AbortController();
    const leave = () => detach.abort();
    if (signal?.aborted) leave();
    signal?.addEventListener('abort', leave, { once: true });
    // The computer may fall asleep while it waits for news. Then no answer comes.
    const timer = setTimeout(leave, HOLD_MS + LATE_MS);
    let pending: PendingRequest | undefined;
    try {
      const onSent = (sent: PendingRequest) => (pending = sent);
      return this.expect('history', await this.request({ op: 'history', agentId, sessionId, known, seen }, { detach: detach.signal, onSent }));
    } catch (error) {
      if (!(error instanceof DetachedError)) throw error;
      if (pending) this.cancel(pending).catch(() => {}); // frees its place on the computer
      throw signal?.aborted ? error : new OfflineError();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  }

  /**
   * Types into a session that is open in a terminal. Its history then shows what happens.
   * With `queue`, the computer keeps the message until the agent is done.
   */
  async type(agentId: string, sessionId: string, text: string, queue?: boolean, attachments?: string[]): Promise<void> {
    this.expect('type', await this.request({ op: 'type', agentId, sessionId, text, queue, attachments }));
  }

  /** Takes back a message that waits for such a session. */
  async unqueue(sessionId: string, messageId: string): Promise<void> {
    this.expect('unqueue', await this.request({ op: 'unqueue', sessionId, messageId }));
  }

  /** Interrupts such a session. */
  async interrupt(agentId: string, sessionId: string): Promise<void> {
    this.expect('interrupt', await this.request({ op: 'interrupt', agentId, sessionId }));
  }

  /**
   * Checks on several chats at once. Every live chat occupies two connections, and phones allow
   * only about five to the same server, so chats in the background are checked this way instead.
   */
  async progress(requestIds: string[], detail?: string): Promise<Progress[]> {
    return this.expect('progress', await this.request({ op: 'progress', requestIds, detail })).running;
  }

  /** Stops a request that this app is no longer connected to. */
  async cancel(pending: PendingRequest): Promise<void> {
    await (await this.getClient()).cancelTask(pending.taskId);
  }

  async approve(approvalId: string, allow: boolean): Promise<void> {
    this.expect('approve', await this.request({ op: 'approve', approvalId, allow }));
  }

  /** A picture of the computer's screen, as it is now. */
  async screenshot(display?: number): Promise<Success<'screenshot'>> {
    return this.expect('screenshot', await this.request({ op: 'screenshot', display }));
  }

  /** Sends a picture, a JPEG in base64, for a later message. Returns its id. */
  async attach(picture: string): Promise<string> {
    const id = randomId();
    const total = Math.ceil(picture.length / ATTACHMENT_PIECE);
    let next = 0;
    const work = async () => {
      while (next < total) {
        const index = next++;
        const data = picture.slice(index * ATTACHMENT_PIECE, (index + 1) * ATTACHMENT_PIECE);
        this.expect('attach', await this.request({ op: 'attach', id, index, total, data }));
      }
    };
    // Few at a time, because phones allow few connections.
    await Promise.all(Array.from({ length: UPLOADS }, work));
    return id;
  }

  async chat(options: ChatOptions): Promise<ChatResult> {
    const { agentId, text, conversationId, newConversationId, sessionId, attachments } = options;
    const result = await this.request({ op: 'chat', agentId, text, conversationId, newConversationId, sessionId, attachments }, options);
    return result.ok ? this.expect('chat', result) : result;
  }

  /** Waits for a request that was sent earlier, possibly by a previous run of the app. */
  async resume(pending: PendingRequest, signal?: AbortSignal): Promise<ChatResult> {
    const client = await this.getClient();
    const session = await client.connect({ taskId: pending.taskId });
    const result = await this.finish(session, pending, { signal });
    return result.ok ? this.expect('chat', result) : result;
  }

  close(): void {
    this.client?.then((client) => client.destroy()).catch(() => {});
    this.client = undefined;
  }

  private getClient(): Promise<TaskClient> {
    this.client ??= TaskClient.create({ billingMode: 'free', ...blocksLogin(this.credentials.apiKey) }).catch((error) => {
      this.client = undefined; // let the next request try again
      throw error;
    });
    return this.client;
  }

  private async request(request: BridgeRequest, options: Partial<ChatOptions> = {}, isRetry = false): Promise<BridgeResult> {
    const client = await this.getClient();
    const to = request.op === 'claim' || request.op === 'info' ? undefined : await this.takeOneTimeKey();
    if (options.signal?.aborted) throw new StoppedError();
    const sentAt = Date.now();
    const { requestId, secretKey, envelope } = sealRequest(this.key, this.credentials.deviceId, request, to);
    const session = await client.sendMessage({
      agentName: this.credentials.agentName,
      requestParts: [textPart(envelope, 'request')],
      stream: Boolean(options.onEvent),
    });
    const pending = { taskId: session.taskId, requestId, secretKey };
    options.onSent?.(pending);
    const result = await this.finish(session, pending, options, true);
    if (result.ok || !result.isKeyUnknown) return result;
    // The computer was restarted and did not run this. Its answer is authenticated, so sending again is safe.
    this.oneTimeKeys = [];
    return isRetry || Date.now() - sentAt > RESEND_WITHIN_MS ? result : this.request(request, options, true);
  }

  private async takeOneTimeKey(): Promise<string> {
    for (;;) {
      const key = this.oneTimeKeys.shift();
      if (key) return key;
      await this.info();
    }
  }

  private async finish(
    session: TaskSession,
    pending: PendingRequest,
    { signal, detach, onEvent, onReceived }: Pick<ChatOptions, 'signal' | 'detach' | 'onEvent' | 'onReceived'>,
    detectOffline = false,
  ): Promise<BridgeResult> {
    const opener = new ReplyOpener(this.key, pending);
    let stopped = false;
    const stop = () => {
      stopped = true;
      session.cancel().catch(() => {});
    };
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop, { once: true });

    // The bridge acknowledges right away. Without that, cancel, so that an old
    // message does not start running when the computer wakes up later.
    let giveUp = (_: Error) => {};
    const gaveUp = new Promise<never>((_, reject) => (giveUp = reject));
    gaveUp.catch(() => {});
    const timer = detectOffline
      ? setTimeout(() => {
          session.cancel().catch(() => {});
          giveUp(new OfflineError());
        }, OFFLINE_AFTER_MS)
      : undefined;
    let isAcknowledged = false;
    const detachIfReady = () => {
      if (isAcknowledged && detach?.aborted && !stopped) giveUp(new DetachedError());
    };
    detach?.addEventListener('abort', detachIfReady, { once: true });
    const acknowledged = () => {
      clearTimeout(timer);
      isAcknowledged = true;
      onReceived?.();
      detachIfReady();
    };
    // The SDK sends status messages of its own, even before the bridge sees the request.
    session.onProgress((event) => event.message === RECEIVED && acknowledged());

    if (onEvent) {
      session.onStream((ref) => {
        void (async () => {
          try {
            for await (const sealed of ref.open().events<SealedEvent>()) {
              const event = opener.event(sealed);
              if (event && !stopped) onEvent(event);
            }
          } catch {
            // Live text is optional. The authenticated result decides the outcome.
          }
        })();
      });
    }

    try {
      const terminal = await Promise.race([session.waitForTerminal(), gaveUp]);
      if (terminal.state === 'completed') {
        const chunks = await Promise.all(
          session.listArtifacts().map(async (ref) => new TextDecoder().decode((await session.downloadArtifact(ref)).data)),
        );
        const { result, oneTimeKeys } = opener.finish(chunks);
        this.oneTimeKeys = [...this.oneTimeKeys, ...oneTimeKeys].slice(-MAX_ONE_TIME_KEYS);
        if (stopped && !result.ok) throw new StoppedError();
        return result;
      }
      if (stopped || terminal.state === 'canceled') throw new StoppedError();
      const reason = String(terminal.error ?? terminal.reason ?? '');
      if (reason.includes('agent_unavailable')) throw new OfflineError();
      throw new Error(reason || 'The computer could not handle the request.');
    } finally {
      clearTimeout(timer);
      detach?.removeEventListener('abort', detachIfReady);
      signal?.removeEventListener('abort', stop);
      session.close();
    }
  }

  private expect<Op extends BridgeRequest['op']>(op: Op, result: BridgeResult): Success<Op> {
    if (!result.ok) throw new Error(result.error);
    if (result.op !== op) throw new Error('Unexpected reply from the computer.');
    return result as Success<Op>;
  }
}

export interface PairedComputer {
  credentials: Credentials;
  name: string;
  agents: AgentInfo[];
}

/** Trades a pairing code for a long-term device key. */
export async function pairWithCode(code: string, deviceName: string): Promise<PairedComputer> {
  const { agentName, apiKey, deviceId, secret } = decodePairingCode(code);
  const own = generateKeyPair();
  const connection = new Connection({ agentName, apiKey, deviceId, key: toBase64Url(secret) });
  try {
    const result = await connection.claim(toBase64Url(own.publicKey), deviceName);
    const key = toBase64Url(deriveDeviceKey(own.secretKey, fromBase64Url(result.publicKey), secret));
    return { credentials: { agentName, apiKey, deviceId, key }, name: result.computerName, agents: result.agents };
  } finally {
    connection.close();
  }
}
