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
  openRequest,
  parseEnvelope,
  type Progress,
  randomId,
  ReplySealer,
  type SealedEvent,
  toBase64Url,
} from '@phone-to-agent/protocol';
import { setTimeout as sleep } from 'node:timers/promises';
import { adapters, type AgentConfig } from './agents/index.ts';
import { pressEscape, typeInto } from './agents/panes.ts';
import { findSession, listSessions, readHistory } from './agents/sessions.ts';
import { sendToLinked, stopLinked } from './claude-link.ts';
import { OneTimeKeys } from './one-time-keys.ts';
import type { Config, Conversation, Device, Store } from './store.ts';

/** Handed out with `info`. Allows this many messages before the first reply. */
const NEW_KEYS = 10;
/** Handed out with other replies: one for the key that was used, one to make up for lost replies. */
const REPLACEMENT_KEYS = 2;
const EVENT_FLUSH_MS = 100;
const APPROVAL_TIMEOUT_MS = 30 * 60_000;

interface OpenApproval {
  deviceId: string;
  approval: Approval;
  answer: (allow: boolean) => void;
}

export class BridgeServer {
  private readonly store: Store;
  private readonly findAgents: () => void;
  private readonly oneTimeKeys = new OneTimeKeys();
  private readonly busy = new Set<string>();
  private readonly approvals = new Map<string, OpenApproval>();
  /** Chat requests in progress, by request id. */
  private readonly running = new Map<string, { deviceId: string; progress: Required<Progress> }>();

  /** `findAgents` adds agents that were installed since. */
  constructor(store: Store, findAgents: () => void = () => {}) {
    this.store = store;
    this.findAgents = findAgents;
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
      result = await this.run(device, envelope.requestId, request, signal, events);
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
        return { ok: true, op: 'info', computerName: config.computerName, agents: agentInfo(config) };
      case 'unpair':
        this.store.removeDevice(device.id);
        console.log(`${JSON.stringify(device.name)} unpaired itself.`);
        return { ok: true, op: 'unpair' };
      case 'chat':
        return this.chat(config, device, requestId, request, signal, events);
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
        const session = await findSession(agent, request.sessionId);
        const { state, updatedAt } = session;
        const messages = updatedAt === request.known ? undefined : readHistory(agent, session);
        return { ok: true, op: 'history', state, canType: session.isLinked || session.pane !== undefined, updatedAt, messages };
      }
      case 'type':
        await this.typeIntoSession(findAgent(config, request.agentId), request.sessionId, request.text);
        return { ok: true, op: 'type' };
      case 'interrupt': {
        const { isLinked, pane, state } = await findSession(findAgent(config, request.agentId), request.sessionId);
        if (!isLinked && !pane) throw new Error('This session is no longer open in a terminal that can be reached.');
        if (state !== 'working' && state !== 'waiting') return { ok: true, op: 'interrupt' };
        if (isLinked) await stopLinked(request.sessionId);
        else pressEscape(pane!);
        return { ok: true, op: 'interrupt' };
      }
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

  private async typeIntoSession(agent: AgentConfig, sessionId: string, text: string): Promise<void> {
    if (typeof text !== 'string' || !text.trim()) throw new Error('The message is empty.');
    const { isLinked, pane, state, updatedAt } = await findSession(agent, sessionId);
    if (!isLinked && !pane) throw new Error('This session is no longer open in a terminal that can be reached.');
    // While it asks for permission, the text could count as the answer.
    if (state !== 'open') throw new Error('The agent is busy on the computer. Wait until it is done, or stop it.');
    if (isLinked) return sendToLinked(sessionId, text);
    await typeInto(pane!, text);
    for (let i = 0; i < 20; i++) {
      await sleep(250);
      const now = await findSession(agent, sessionId);
      if (now.state !== 'open' || now.updatedAt !== updatedAt) return;
    }
    throw new Error('The terminal did not react to the message. Have a look at it on the computer.');
  }

  private async chat(
    config: Config,
    device: Device,
    requestId: string,
    request: Extract<BridgeRequest, { op: 'chat' }>,
    signal: AbortSignal,
    events: EventBuffer,
  ): Promise<BridgeResult> {
    const agent = findAgent(config, request.agentId);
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

function findAgent(config: Config, id: string): AgentConfig {
  const agent = config.agents.find((candidate) => candidate.id === id);
  if (!agent) throw new Error('This agent is no longer set up on the computer.');
  return agent;
}

function agentInfo(config: Config): AgentInfo[] {
  return config.agents.map(({ id, name, type }) => ({ id, name, type }));
}

/** Merges bursts of small text deltas into fewer messages. */
class EventBuffer {
  private readonly sealer: ReplySealer;
  private readonly send: (event: SealedEvent) => void;
  private text = '';
  private timer: NodeJS.Timeout | undefined;

  constructor(sealer: ReplySealer, send: (event: SealedEvent) => void) {
    this.sealer = sealer;
    this.send = send;
  }

  push(event: BridgeEvent): void {
    if (event.type === 'delta') {
      this.text += event.text;
      this.timer ??= setTimeout(() => this.flush(), EVENT_FLUSH_MS);
    } else {
      this.flush();
      this.send(this.sealer.event(event));
    }
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.text) this.send(this.sealer.event({ type: 'delta', text: this.text }));
    this.text = '';
  }
}
