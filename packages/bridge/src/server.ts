/** Handles decrypted requests. Knows nothing about Blocks, so tests can call it directly. */
import {
  type AgentInfo,
  type Approval,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResult,
  deriveDeviceKey,
  fromBase64Url,
  generateKeyPair,
  HOLD_MS,
  openRequest,
  parseEnvelope,
  type Progress,
  type QueuedMessage,
  randomId,
  ReplySealer,
  type SealedEvent,
  toBase64Url,
} from '@phone-to-agent/protocol';
import { setTimeout as sleep } from 'node:timers/promises';
import { adapters, type AgentConfig } from './agents/index.ts';
import { pressEscape, typeInto } from './agents/panes.ts';
import { findSession, hasNews, listSessions, readHistory, type Session } from './agents/sessions.ts';
import { Attachments } from './attachments.ts';
import { OneTimeKeys } from './one-time-keys.ts';
import { canTakeScreenshot, takeScreenshot } from './screenshot.ts';
import type { Config, Conversation, Device, Store } from './store.ts';
import { TypingQueue } from './typing-queue.ts';

/** Handed out with `info`. Allows this many messages before the first reply. */
const NEW_KEYS = 10;
/** Handed out with other replies: one for the key that was used, one to make up for lost replies. */
const REPLACEMENT_KEYS = 2;
const EVENT_FLUSH_MS = 100;
const APPROVAL_TIMEOUT_MS = 30 * 60_000;
/** Each waiting message occupies a slot, and answers to permission requests need free ones. See CONCURRENCY. */
const MAX_WAITING = 16;
/** Requests that wait for news occupy slots too. Above this, they are answered right away. */
const MAX_HOLDING = 8;
const NEWS_CHECK_MS = 250;
/** Some changes, such as a question in the terminal, do not show in the file. Noticing them starts a program. */
const STATE_CHECK_MS = 2000;
const ID = /^[A-Za-z0-9_-]{22}$/;

interface OpenApproval {
  deviceId: string;
  approval: Approval;
  answer: (allow: boolean) => void;
}

type RunningProgress = Progress & Required<Pick<Progress, 'text' | 'tools'>>;

export class BridgeServer {
  private readonly store: Store;
  private readonly findAgents: () => void;
  private readonly takeScreenshot: typeof takeScreenshot;
  private readonly oneTimeKeys = new OneTimeKeys();
  /** Resolves when the last message of a conversation is done, by conversation id. */
  private readonly lastTurns = new Map<string, Promise<void>>();
  /** Chat messages that wait for an earlier one. */
  private waiting = 0;
  /** `history` requests that wait for news. */
  private holding = 0;
  private readonly typing: TypingQueue;
  private readonly attachments: Attachments;
  private readonly approvals = new Map<string, OpenApproval>();
  /** Chat requests in progress or waiting, by request id. */
  private readonly running = new Map<string, { deviceId: string; progress: RunningProgress }>();

  /** `findAgents` adds agents that were installed since. */
  constructor(store: Store, findAgents: () => void = () => {}, screenshot = takeScreenshot) {
    this.takeScreenshot = screenshot;
    this.store = store;
    this.findAgents = findAgents;
    this.attachments = new Attachments(store.dir);
    this.typing = new TypingQueue(
      (...message) => this.typeWhenIdle(...message),
      (deviceId) => this.store.readDevice(deviceId) !== undefined,
    );
  }

  /**
   * Processes one sealed request and returns the sealed result chunks.
   * Throws only when the sender cannot be authenticated; the message then
   * travels unencrypted, so it must not contain anything sensitive.
   * Calls `onAccepted` once the request has its place in the queue and `progress` knows about it.
   */
  async handle(text: string, signal: AbortSignal, send: (event: SealedEvent) => void, onAccepted = () => {}): Promise<string[]> {
    const envelope = parseEnvelope(text);
    const device = this.store.readDevice(envelope.deviceId);
    if (!device) throw new Error('This phone is not paired with this computer.');
    if (device.pendingUntil !== undefined && device.pendingUntil < Date.now()) {
      this.store.removeDevice(device.id);
      throw new Error('The pairing code has expired.');
    }
    const key = fromBase64Url(device.key);
    // Comes first: a repeated request must never get the answer that it did not run.
    if (this.store.hasSeen(envelope.requestId)) throw new Error('Duplicate request.');
    const sealer = new ReplySealer(key, envelope);
    const { to } = envelope;
    const oneTimeKey = to ? this.oneTimeKeys.get(device.id, to) : undefined;
    if (to && !oneTimeKey) {
      const error = 'The computer was restarted. Please send the message again.';
      return sealer.finish({ result: { ok: false, error, isKeyUnknown: true }, oneTimeKeys: [] });
    }
    const request = openRequest(key, envelope, oneTimeKey);
    if (to) this.oneTimeKeys.erase(device.id, to);
    this.store.markSeen(envelope.requestId);

    const events = new EventBuffer(sealer, send);
    let result: BridgeResult;
    try {
      const running = this.run(device, envelope.requestId, request, signal, events);
      onAccepted();
      result = await running;
    } catch (error) {
      result = { ok: false, error: signal.aborted ? 'Stopped.' : error instanceof Error ? error.message : String(error) };
    }
    events.flush();
    if (result.ok && result.op === 'unpair') this.oneTimeKeys.eraseAll(device.id);
    const isLast = result.ok && (result.op === 'claim' || result.op === 'unpair');
    const count = isLast ? 0 : request.op === 'info' ? NEW_KEYS : REPLACEMENT_KEYS;
    return sealer.finish({ result, oneTimeKeys: this.oneTimeKeys.create(device.id, count) });
  }

  private async run(
    device: Device,
    requestId: string,
    request: BridgeRequest,
    signal: AbortSignal,
    events: EventBuffer,
  ): Promise<BridgeResult> {
    if (request.op === 'info' || request.op === 'claim') this.findAgents();
    const config = this.store.readConfig();
    // A pairing code is only good for pairing, and a paired phone cannot pair again.
    if ((request.op === 'claim') !== (device.pendingUntil !== undefined)) throw new Error('Unexpected request.');
    switch (request.op) {
      case 'claim': {
        const own = generateKeyPair();
        const deviceKey = deriveDeviceKey(own.secretKey, fromBase64Url(request.publicKey), fromBase64Url(device.key));
        const name = String(request.deviceName).slice(0, 80) || 'Phone';
        this.store.writeDevice({ id: device.id, name, key: toBase64Url(deviceKey), pairedAt: new Date().toISOString() });
        console.log(`Paired with ${JSON.stringify(name)}.`);
        const publicKey = toBase64Url(own.publicKey);
        return { ok: true, op: 'claim', publicKey, computerName: config.computerName, agents: agentInfo(config) };
      }
      case 'info':
        return { ok: true, op: 'info', computerName: config.computerName, agents: agentInfo(config), canQueue: true, canScreenshot: canTakeScreenshot(), canAttach: true };
      case 'unpair':
        this.store.removeDevice(device.id);
        console.log(`${JSON.stringify(device.name)} unpaired itself.`);
        return { ok: true, op: 'unpair' };
      case 'chat':
        return this.chat(device, requestId, request, signal, events);
      case 'sessions': {
        const sessions = await listSessions(config.agents, this.store.sessionsOf(device.id));
        const invitations = this.store.readDevice(device.id)?.invitations?.filter(({ until }) => until > Date.now());
        return { ok: true, op: 'sessions', sessions, invitations: invitations?.map(({ code }) => code) };
      }
      case 'invitation-done': {
        const current = this.store.readDevice(device.id);
        const invitations = current?.invitations?.filter(({ deviceId }) => deviceId !== request.deviceId);
        if (current) this.store.writeDevice({ ...current, invitations: invitations?.length ? invitations : undefined });
        return { ok: true, op: 'invitation-done' };
      }
      case 'history': {
        const agent = findAgent(config, request.agentId);
        let session = await findSession(agent, request.sessionId);
        if (request.seen !== undefined) session = await this.waitForNews(device.id, agent, session, request.seen, signal);
        const { state, updatedAt } = session;
        const messages = updatedAt === request.known ? undefined : readHistory(agent, session);
        const queued = this.typing.list(device.id, request.sessionId);
        return { ok: true, op: 'history', state, canType: canType(session), updatedAt, messages, queued, version: versionOf(session, queued) };
      }
      case 'type': {
        const { agentId, sessionId, queue } = request;
        const text = this.attachments.compose(device.id, request.text, request.attachments);
        const agent = findAgent(config, agentId);
        const session = await findSession(agent, sessionId);
        if (!canType(session)) throw new Error(NOT_OPEN);
        if (queue) this.typing.add(device.id, agentId, sessionId, text);
        // While it asks for permission, the text could count as the answer.
        else if (session.state !== 'open' || this.typing.isActive(sessionId)) {
          throw new Error('The agent is busy on the computer. Wait until it is done, or stop it.');
        } else await enterText(agent, session, text);
        return { ok: true, op: 'type' };
      }
      case 'attach':
        this.attachments.add(device.id, request);
        return { ok: true, op: 'attach' };
      case 'unqueue':
        this.typing.remove(device.id, request.sessionId, request.messageId);
        return { ok: true, op: 'unqueue' };
      case 'interrupt': {
        const { link, pane, state } = await findSession(findAgent(config, request.agentId), request.sessionId);
        if (!link && !pane) throw new Error(NOT_OPEN);
        if (state !== 'working' && state !== 'waiting') return { ok: true, op: 'interrupt' };
        if (link) await link.stop();
        else pressEscape(pane!);
        return { ok: true, op: 'interrupt' };
      }
      case 'progress': {
        const running = request.requestIds.flatMap((id): Progress[] => {
          const item = this.running.get(id);
          if (item?.deviceId !== device.id) return [];
          const { isQueued, approvals } = item.progress;
          return [id === request.detail ? item.progress : { requestId: id, isQueued, approvals }];
        });
        return { ok: true, op: 'progress', running };
      }
      case 'approve': {
        const open = this.approvals.get(request.approvalId);
        if (open?.deviceId !== device.id) throw new Error('This was already answered, or the agent moved on.');
        open.answer(request.allow === true);
        return { ok: true, op: 'approve' };
      }
      case 'screenshot': {
        const { display = 0 } = request;
        if (!Number.isInteger(display) || display < 0) throw new Error('Unexpected request.');
        return { ok: true, op: 'screenshot', ...(await this.takeScreenshot(display, signal, this.store.dir)) };
      }
      default:
        throw new Error('This computer runs an older bridge that does not know this request. Please update it.');
    }
  }

  /** Resolves with the session once it is different from what the phone has seen, or after a while. */
  private async waitForNews(deviceId: string, agent: AgentConfig, session: Session, seen: string, signal: AbortSignal): Promise<Session> {
    const version = () => versionOf(session, this.typing.list(deviceId, session.id));
    if (version() !== seen || this.holding >= MAX_HOLDING) return session;
    this.holding++;
    try {
      const until = Date.now() + HOLD_MS;
      let checkedAt = Date.now();
      while (Date.now() < until) {
        await sleep(NEWS_CHECK_MS, undefined, { signal });
        if (Date.now() - checkedAt >= STATE_CHECK_MS || hasNews(session)) {
          session = await findSession(agent, session.id);
          checkedAt = Date.now();
          // It may have been revoked in the meantime.
          if (!this.store.readDevice(deviceId)) throw new Error('This phone is not paired with this computer.');
        }
        if (version() !== seen) break;
      }
      return session;
    } finally {
      this.holding--;
    }
  }

  /** For the queue: enters the text if the agent is idle, and waits until the agent reacts. */
  private async typeWhenIdle(agentId: string, sessionId: string, text: string, onStart: () => boolean): Promise<boolean> {
    const agent = findAgent(this.store.readConfig(), agentId);
    const session = await findSession(agent, sessionId);
    if (!canType(session)) throw new Error(NOT_OPEN);
    // While it asks for permission, the text could count as the answer.
    if (session.state !== 'open' || !onStart()) return false;
    await enterText(agent, session, text);
    // Otherwise the next message could go out before this one has started.
    if (session.link) await hasReacted(agent, session).catch(() => {});
    return true;
  }

  /** Waits for the earlier messages of the conversation, and then runs the agent. */
  private async chat(
    device: Device,
    requestId: string,
    request: Extract<BridgeRequest, { op: 'chat' }>,
    signal: AbortSignal,
    events: EventBuffer,
  ): Promise<BridgeResult> {
    findAgent(this.store.readConfig(), request.agentId);
    const message = { ...request, text: this.attachments.compose(device.id, request.text, request.attachments) };
    const conversationId = request.conversationId ?? request.newConversationId ?? randomId();
    if (!ID.test(conversationId)) throw new Error('Unexpected request.');

    // Everything up to the first `await` happens in the order in which the messages arrive.
    const previous = this.lastTurns.get(conversationId);
    if (previous && this.waiting >= MAX_WAITING) throw new Error('Too many messages are waiting. Send this again when the agent is done.');
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    // Includes the earlier ones, because this message may leave the queue before they are done.
    const turn = previous ? previous.then(() => ended) : ended;
    this.lastTurns.set(conversationId, turn);
    void turn.then(() => {
      if (this.lastTurns.get(conversationId) === turn) this.lastTurns.delete(conversationId);
    });
    const progress: RunningProgress = { requestId, approvals: [], text: '', tools: [] };
    this.running.set(requestId, { deviceId: device.id, progress });
    try {
      if (previous) {
        progress.isQueued = true;
        this.waiting++;
        try {
          await unlessAborted(previous, signal);
        } finally {
          this.waiting--;
          delete progress.isQueued;
        }
        // Much may have changed in the meantime.
        if (!this.store.readDevice(device.id)) throw new Error('This phone is not paired with this computer.');
      }
      return await this.runTurn(device, conversationId, message, progress, signal, events);
    } finally {
      this.running.delete(requestId);
      end();
    }
  }

  private async runTurn(
    device: Device,
    conversationId: string,
    request: Extract<BridgeRequest, { op: 'chat' }>,
    progress: RunningProgress,
    signal: AbortSignal,
    events: EventBuffer,
  ): Promise<BridgeResult> {
    const agent = findAgent(this.store.readConfig(), request.agentId);
    const existing = this.store.readConversation(conversationId);
    const isOwn = existing?.deviceId === device.id && existing.agentId === agent.id;
    if (existing ? !isOwn : request.conversationId) {
      throw new Error('The computer no longer has this conversation. Start a new one.');
    }
    const emit = (event: BridgeEvent) => {
      if (event.type === 'delta') progress.text += event.text;
      else if (event.type === 'tool') progress.tools.push({ name: event.name, detail: event.detail });
      else if (event.type === 'approval') progress.approvals.push(event.approval);
      else progress.approvals = progress.approvals.filter((approval) => approval.id !== event.id);
      events.push(event);
    };
    const conversation: Conversation = existing ?? { deviceId: device.id, agentId: agent.id };
    const save = (session?: string) =>
      this.store.writeConversation(conversationId, Object.assign(conversation, { session }));
    try {
      let fork = false;
      const attached = existing?.cwd ? existing.session : existing ? undefined : request.sessionId;
      if (attached) {
        const session = await findSession(agent, attached);
        // Two programs must not write to one session.
        fork = session.state !== 'closed';
        conversation.cwd = session.cwd;
      }
      if (!existing) save(attached);
      const text = await adapters[agent.type]({ ...agent, cwd: conversation.cwd ?? agent.cwd }, {
        text: request.text,
        session: conversation.session,
        fork,
        signal,
        onEvent: emit,
        onSession: save,
        askApproval: (tool, detail, approvalSignal) =>
          this.askApproval(device.id, { id: randomId(), tool, detail }, approvalSignal, emit),
      });
      return { ok: true, op: 'chat', text, conversationId };
    } catch (error) {
      if (signal.aborted) throw error;
      // Include the id so the phone can carry on in the same conversation, if it got that far.
      const saved = this.store.readConversation(conversationId) ? conversationId : undefined;
      return { ok: false, error: error instanceof Error ? error.message : String(error), conversationId: saved };
    }
  }

  /** Resolves with the user's answer, or false if there is none in time. Rejects if `signal` aborts. */
  private askApproval(
    deviceId: string,
    approval: Approval,
    signal: AbortSignal,
    emit: (event: BridgeEvent) => void,
  ): Promise<boolean> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const close = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.approvals.delete(approval.id);
        emit({ type: 'approval-done', id: approval.id });
      };
      const answer = (allow: boolean) => {
        close();
        resolve(allow);
      };
      const abort = () => {
        close();
        reject(signal.reason);
      };
      const timer = setTimeout(() => answer(false), APPROVAL_TIMEOUT_MS);
      signal.addEventListener('abort', abort, { once: true });
      this.approvals.set(approval.id, { deviceId, approval, answer });
      emit({ type: 'approval', approval });
    });
  }
}

const NOT_OPEN = 'This session is no longer open in a terminal that can be reached.';

/** Different whenever the phone would show something different. */
const versionOf = (session: Session, queued: QueuedMessage[] | undefined) =>
  JSON.stringify([session.updatedAt, session.state, canType(session), queued?.map(({ id, error }) => [id, error])]);

const canType = ({ link, pane }: Session) => link !== undefined || pane !== undefined;

async function enterText(agent: AgentConfig, session: Session, text: string): Promise<void> {
  if (session.link) return session.link.send(text);
  await typeInto(session.pane!, text);
  if (!(await hasReacted(agent, session))) {
    throw new Error('The terminal did not react to the message. Have a look at it on the computer.');
  }
}

/** Waits a few seconds for something to happen in a session. */
async function hasReacted(agent: AgentConfig, { id, updatedAt }: Session): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    const now = await findSession(agent, id);
    if (now.state !== 'open' || now.updatedAt !== updatedAt) return true;
  }
  return false;
}

async function unlessAborted(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function findAgent(config: Config, id: string): AgentConfig {
  const agent = config.agents.find((candidate) => candidate.id === id);
  if (!agent) throw new Error('This agent is no longer set up on the computer.');
  return agent;
}

function agentInfo(config: Config): AgentInfo[] {
  return config.agents.map(({ id, name, type }) => ({ id, name, type }));
}

/** Merges bursts of small text deltas into fewer messages. The first one after a pause goes out right away. */
class EventBuffer {
  private readonly sealer: ReplySealer;
  private readonly send: (event: SealedEvent) => void;
  private text = '';
  private timer: NodeJS.Timeout | undefined;
  private sentAt = 0;

  constructor(sealer: ReplySealer, send: (event: SealedEvent) => void) {
    this.sealer = sealer;
    this.send = send;
  }

  push(event: BridgeEvent): void {
    if (event.type === 'delta') {
      this.text += event.text;
      const wait = this.sentAt + EVENT_FLUSH_MS - Date.now();
      if (wait <= 0) this.flush();
      else this.timer ??= setTimeout(() => this.flush(), Math.min(wait, EVENT_FLUSH_MS));
    } else {
      this.flush();
      this.send(this.sealer.event(event));
    }
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.text) return;
    this.sentAt = Date.now();
    this.send(this.sealer.event({ type: 'delta', text: this.text }));
    this.text = '';
  }
}
