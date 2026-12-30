/** Handles decrypted requests. Knows nothing about Blocks, so tests can call it directly. */
import {
  type AgentInfo,
  type Approval,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResult,
  deriveDeviceKey,
  EventSealer,
  fromBase64Url,
  generateKeyPair,
  openRequest,
  parseEnvelope,
  type Progress,
  randomId,
  type SealedEvent,
  sealResult,
  toBase64Url,
} from '@phone-to-agent/protocol';
import { adapters } from './agents/index.ts';
import type { Config, Device, Store } from './store.ts';

const EVENT_FLUSH_MS = 100;
const APPROVAL_TIMEOUT_MS = 30 * 60_000;

interface OpenApproval {
  deviceId: string;
  approval: Approval;
  answer: (allow: boolean) => void;
}

export class BridgeServer {
  private readonly store: Store;
  private readonly busy = new Set<string>();
  private readonly approvals = new Map<string, OpenApproval>();
  /** Chat requests in progress, by request id. */
  private readonly running = new Map<string, { deviceId: string; progress: Required<Progress> }>();

  constructor(store: Store) {
    this.store = store;
  }

  /**
   * Processes one sealed request and returns the sealed result chunks.
   * Throws only when the sender cannot be authenticated; the message then
   * travels unencrypted, so it must not contain anything sensitive.
   */
  async handle(text: string, signal: AbortSignal, send: (event: SealedEvent) => void): Promise<string[]> {
    const envelope = parseEnvelope(text);
    const device = this.store.readDevice(envelope.deviceId);
    if (!device) throw new Error('This phone is not paired with this computer.');
    if (device.pendingUntil !== undefined && device.pendingUntil < Date.now()) {
      this.store.removeDevice(device.id);
      throw new Error('The pairing code has expired.');
    }
    const key = fromBase64Url(device.key);
    const request = openRequest(key, envelope);
    if (!this.store.markSeen(envelope.requestId)) throw new Error('Duplicate request.');

    const events = new EventBuffer(new EventSealer(key, envelope.requestId), send);
    let result: BridgeResult;
    try {
      result = await this.run(device, envelope.requestId, request, signal, events);
    } catch (error) {
      result = { ok: false, error: signal.aborted ? 'Stopped.' : error instanceof Error ? error.message : String(error) };
    }
    events.flush();
    return sealResult(key, envelope.requestId, result);
  }

  private async run(
    device: Device,
    requestId: string,
    request: BridgeRequest,
    signal: AbortSignal,
    events: EventBuffer,
  ): Promise<BridgeResult> {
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
        return { ok: true, op: 'info', computerName: config.computerName, agents: agentInfo(config) };
      case 'unpair':
        this.store.removeDevice(device.id);
        console.log(`${JSON.stringify(device.name)} unpaired itself.`);
        return { ok: true, op: 'unpair' };
      case 'chat':
        return this.chat(config, device, requestId, request, signal, events);
      case 'progress': {
        const running = request.requestIds.flatMap((id): Progress[] => {
          const item = this.running.get(id);
          if (item?.deviceId !== device.id) return [];
          return [id === request.detail ? item.progress : { requestId: id, approvals: item.progress.approvals }];
        });
        return { ok: true, op: 'progress', running };
      }
      case 'approve': {
        const open = this.approvals.get(request.approvalId);
        if (open?.deviceId !== device.id) throw new Error('This was already answered, or the agent moved on.');
        open.answer(request.allow === true);
        return { ok: true, op: 'approve' };
      }
      default:
        throw new Error('This computer runs an older bridge that does not know this request. Please update it.');
    }
  }

  private async chat(
    config: Config,
    device: Device,
    requestId: string,
    request: Extract<BridgeRequest, { op: 'chat' }>,
    signal: AbortSignal,
    events: EventBuffer,
  ): Promise<BridgeResult> {
    const agent = config.agents.find((candidate) => candidate.id === request.agentId);
    if (!agent) throw new Error('This agent is no longer set up on the computer.');
    if (typeof request.text !== 'string' || !request.text.trim()) throw new Error('The message is empty.');

    const conversationId = request.conversationId ?? randomId();
    const existing = request.conversationId ? this.store.readConversation(conversationId) : undefined;
    if (request.conversationId && (existing?.deviceId !== device.id || existing.agentId !== agent.id)) {
      throw new Error('The computer no longer has this conversation. Start a new one.');
    }
    if (this.busy.has(conversationId)) throw new Error('The agent is still working on your previous message.');

    this.busy.add(conversationId);
    const progress: Required<Progress> = { requestId, approvals: [], text: '', tools: [] };
    this.running.set(requestId, { deviceId: device.id, progress });
    const emit = (event: BridgeEvent) => {
      if (event.type === 'delta') progress.text += event.text;
      else if (event.type === 'tool') progress.tools.push({ name: event.name, detail: event.detail });
      else if (event.type === 'approval') progress.approvals.push(event.approval);
      else progress.approvals = progress.approvals.filter((approval) => approval.id !== event.id);
      events.push(event);
    };
    const save = (session?: string) =>
      this.store.writeConversation(conversationId, { deviceId: device.id, agentId: agent.id, session });
    if (!existing) save();
    try {
      const text = await adapters[agent.type](agent, {
        text: request.text,
        session: existing?.session,
        signal,
        onEvent: emit,
        onSession: save,
        askApproval: (tool, detail, approvalSignal) =>
          this.askApproval(device.id, { id: randomId(), tool, detail }, approvalSignal, emit),
      });
      return { ok: true, op: 'chat', text, conversationId };
    } catch (error) {
      if (signal.aborted) throw error;
      // Include the id so the phone can carry on in the same conversation.
      return { ok: false, error: error instanceof Error ? error.message : String(error), conversationId };
    } finally {
      this.busy.delete(conversationId);
      this.running.delete(requestId);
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

function agentInfo(config: Config): AgentInfo[] {
  return config.agents.map(({ id, name, type }) => ({ id, name, type }));
}

/** Merges bursts of small text deltas into fewer messages. */
class EventBuffer {
  private readonly sealer: EventSealer;
  private readonly send: (event: SealedEvent) => void;
  private text = '';
  private timer: NodeJS.Timeout | undefined;

  constructor(sealer: EventSealer, send: (event: SealedEvent) => void) {
    this.sealer = sealer;
    this.send = send;
  }

  push(event: BridgeEvent): void {
    if (event.type === 'delta') {
      this.text += event.text;
      this.timer ??= setTimeout(() => this.flush(), EVENT_FLUSH_MS);
    } else {
      this.flush();
      this.send(this.sealer.seal(event));
    }
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.text) this.send(this.sealer.seal({ type: 'delta', text: this.text }));
    this.text = '';
  }
}
