/** App state: paired computers and chats. Kept in memory, saved encrypted. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  type ChatResult,
  Connection,
  type Credentials,
  OfflineError,
  pairWithCode,
  type PendingRequest,
  StoppedError,
} from '@phone-to-agent/client';
import {
  type AgentInfo,
  type Approval,
  type BridgeEvent,
  fromBase64Url,
  openLocal,
  randomBytes,
  randomId,
  sealLocal,
  toBase64Url,
} from '@phone-to-agent/protocol';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { deleteSecret, getSecret, setSecret } from './secrets';

export interface Computer {
  /** The device id this phone has on that computer. */
  id: string;
  name: string;
  agents: AgentInfo[];
}

export interface ToolUse {
  name: string;
  detail?: string;
}

export interface Message {
  id: string;
  role: 'user' | 'agent';
  text: string;
  tools: ToolUse[];
  status: 'working' | 'done' | 'failed';
  error?: string;
  /** Set while the computer works on it, to pick up the reply after a restart. */
  pending?: PendingRequest;
  /** What the agent is waiting for permission to do. */
  approvals?: Approval[];
}

export interface Chat {
  id: string;
  computerId: string;
  agentId: string;
  agentName: string;
  conversationId?: string;
  updatedAt: number;
  messages: Message[];
}

interface State {
  ready: boolean;
  computers: Computer[];
  chats: Record<string, Chat>;
}

let state: State = { ready: false, computers: [], chats: {} };
const listeners = new Set<() => void>();

function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function useStore(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

// ------------------------------------------------------------- persistence

let localKey: Uint8Array;

const save = (name: string, value: unknown) => AsyncStorage.setItem(name, sealLocal(localKey, name, JSON.stringify(value)));

async function load<T>(name: string): Promise<T | undefined> {
  const stored = await AsyncStorage.getItem(name);
  if (!stored) return undefined;
  try {
    return JSON.parse(openLocal(localKey, name, stored)) as T;
  } catch {
    // For example a backup restored to a phone that does not have the key.
    return undefined;
  }
}

const saveComputers = () => save('computers', state.computers);
const saveChat = (id: string) => (state.chats[id] ? save(`chat.${id}`, state.chats[id]) : Promise.resolve());

let loading: Promise<void> | undefined;

export function initStore(): Promise<void> {
  loading ??= (async () => {
    const storedKey = await getSecret('local-key');
    localKey = storedKey ? fromBase64Url(storedKey) : randomBytes(32);
    if (!storedKey) await setSecret('local-key', toBase64Url(localKey));

    const computers = (await load<Computer[]>('computers')) ?? [];
    const names = (await AsyncStorage.getAllKeys()).filter((name) => name.startsWith('chat.'));
    const chats: Record<string, Chat> = {};
    for (const chat of await Promise.all(names.map((name) => load<Chat>(name)))) {
      if (chat && computers.some((computer) => computer.id === chat.computerId)) chats[chat.id] = chat;
    }
    setState({ ready: true, computers, chats });
    pickUpReplies();
    AppState.addEventListener('change', (status) => status === 'active' && pickUpReplies());
  })();
  return loading;
}

// --------------------------------------------------------------- computers

const connections = new Map<string, Promise<Connection>>();

function connectionTo(computerId: string): Promise<Connection> {
  let connection = connections.get(computerId);
  if (!connection) {
    connection = (async () => {
      const secret = await getSecret(`computer.${computerId}`);
      if (!secret) throw new Error('The key for this computer is missing. Pair it again.');
      return new Connection(JSON.parse(secret) as Credentials);
    })();
    connection.catch(() => connections.delete(computerId));
    connections.set(computerId, connection);
  }
  return connection;
}

export async function pairComputer(code: string, deviceName: string): Promise<void> {
  const { credentials, name, agents } = await pairWithCode(code, deviceName);
  await setSecret(`computer.${credentials.deviceId}`, JSON.stringify(credentials));
  setState({ computers: [...state.computers, { id: credentials.deviceId, name, agents }] });
  await saveComputers();
}

export async function refreshComputer(id: string): Promise<void> {
  const { computerName: name, agents } = await (await connectionTo(id)).info();
  setState({ computers: state.computers.map((computer) => (computer.id === id ? { id, name, agents } : computer)) });
  await saveComputers();
}

/** Forgets a computer and its chats. Returns false if the computer could not be told. */
export async function removeComputer(id: string): Promise<boolean> {
  let told = true;
  try {
    const connection = await connectionTo(id);
    await connection.unpair().catch(() => (told = false));
    connection.close();
  } catch {
    told = false;
  }
  connections.delete(id);
  const removed = Object.values(state.chats).filter((chat) => chat.computerId === id);
  for (const chat of removed) for (const message of chat.messages) stopMessage(message.id);
  await deleteSecret(`computer.${id}`);
  await Promise.all(removed.map((chat) => AsyncStorage.removeItem(`chat.${chat.id}`)));
  setState({
    computers: state.computers.filter((computer) => computer.id !== id),
    chats: Object.fromEntries(Object.entries(state.chats).filter(([, chat]) => chat.computerId !== id)),
  });
  await saveComputers();
  return told;
}

// ------------------------------------------------------------------- chats

export function createChat(computerId: string, agent: AgentInfo): string {
  const id = randomId();
  const chat: Chat = { id, computerId, agentId: agent.id, agentName: agent.name, updatedAt: Date.now(), messages: [] };
  setState({ chats: { ...state.chats, [id]: chat } });
  return id; // saved with its first message
}

export async function deleteChat(id: string): Promise<void> {
  for (const message of state.chats[id]?.messages ?? []) stopMessage(message.id);
  const { [id]: _, ...chats } = state.chats;
  setState({ chats });
  await AsyncStorage.removeItem(`chat.${id}`);
}

function updateChat(id: string, update: (chat: Chat) => Partial<Chat>): void {
  const chat = state.chats[id];
  if (chat) setState({ chats: { ...state.chats, [id]: { ...chat, ...update(chat) } } });
}

function updateMessage(chatId: string, messageId: string, update: (message: Message) => Partial<Message>): void {
  updateChat(chatId, (chat) => ({
    messages: chat.messages.map((message) => (message.id === messageId ? { ...message, ...update(message) } : message)),
  }));
}

const findMessage = (chatId: string, messageId: string) =>
  state.chats[chatId]?.messages.find((message) => message.id === messageId);

/** One per working message. */
const controllers = new Map<string, AbortController>();

export function stopMessage(messageId: string): void {
  controllers.get(messageId)?.abort();
}

export function sendMessage(chatId: string, text: string): void {
  const chat = state.chats[chatId];
  if (!chat) return;
  const question: Message = { id: randomId(), role: 'user', text, tools: [], status: 'done' };
  const answer: Message = { id: randomId(), role: 'agent', text: '', tools: [], status: 'working' };
  updateChat(chatId, () => ({ updatedAt: Date.now(), messages: [...chat.messages, question, answer] }));

  const controller = new AbortController();
  controllers.set(answer.id, controller);
  void saveChat(chatId);
  void settle(chatId, answer.id, async () =>
    (await connectionTo(chat.computerId)).chat({
      agentId: chat.agentId,
      text,
      conversationId: chat.conversationId,
      signal: controller.signal,
      onSent: (pending) => {
        updateMessage(chatId, answer.id, () => ({ pending }));
        void saveChat(chatId);
      },
      onEvent: (event) => showEvent(chatId, answer.id, event),
    }),
  );
}

function showEvent(chatId: string, messageId: string, event: BridgeEvent): void {
  updateMessage(chatId, messageId, (message) => {
    if (message.status !== 'working') return {};
    if (event.type === 'delta') return { text: message.text + event.text };
    const approvals = message.approvals ?? [];
    if (event.type === 'approval') return { approvals: [...approvals, event.approval] };
    if (event.type === 'approval-done') return { approvals: approvals.filter((approval) => approval.id !== event.id) };
    return { tools: [...message.tools, { name: event.name, detail: event.detail }] };
  });
}

const answered = new Set<string>();

export async function answerApproval(chatId: string, messageId: string, approvalId: string, allow: boolean): Promise<void> {
  const chat = state.chats[chatId];
  if (!chat) return;
  await (await connectionTo(chat.computerId)).approve(approvalId, allow);
  answered.add(approvalId);
  showEvent(chatId, messageId, { type: 'approval-done', id: approvalId });
}

/** Waits for the outcome of a message and records it. */
async function settle(chatId: string, messageId: string, run: () => Promise<ChatResult>): Promise<void> {
  let outcome: Partial<Message>;
  let conversationId: string | undefined;
  try {
    const result = await run();
    conversationId = result.conversationId;
    outcome = result.ok ? { status: 'done', text: result.text } : { status: 'failed', error: result.error };
  } catch (error) {
    // Losing the connection does not stop the agent. Leave the message as working;
    // the reply is picked up when the app comes back to the foreground.
    const final = error instanceof OfflineError || error instanceof StoppedError;
    const isNetworkError = !final && error instanceof TypeError;
    if (isNetworkError && findMessage(chatId, messageId)?.pending) return;
    outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
  // The original request and a pick-up can both finish; the first one wins.
  if (findMessage(chatId, messageId)?.status !== 'working') return;
  controllers.delete(messageId);
  updateMessage(chatId, messageId, () => ({ ...outcome, pending: undefined, approvals: undefined }));
  updateChat(chatId, (chat) => ({ updatedAt: Date.now(), conversationId: conversationId ?? chat.conversationId }));
  await saveChat(chatId);
}

const pickingUp = new Set<string>();

const APPROVAL_POLL_MS = 5000;

/** After a reconnect there are no live events, so ask whether the agent needs permission. */
async function watchApprovals(chat: Chat, messageId: string, requestId: string): Promise<void> {
  while (findMessage(chat.id, messageId)?.status === 'working' && AppState.currentState === 'active') {
    try {
      const approvals = await (await connectionTo(chat.computerId)).approvals(requestId);
      updateMessage(chat.id, messageId, (message) =>
        message.status === 'working' ? { approvals: approvals.filter(({ id }) => !answered.has(id)) } : {},
      );
    } catch {
      // Offline for now. Try again.
    }
    await new Promise((resolve) => setTimeout(resolve, APPROVAL_POLL_MS));
  }
}

const watching = new Set<string>();

/** Reconnects to messages that were in progress when the app was suspended or closed. */
function pickUpReplies(): void {
  for (const chat of Object.values(state.chats)) {
    for (const { id, status, pending } of chat.messages) {
      if (status !== 'working') continue;
      if (pending && !watching.has(id)) {
        watching.add(id);
        void watchApprovals(chat, id, pending.requestId).finally(() => watching.delete(id));
      }
      if (pickingUp.has(id)) continue;
      if (!pending) {
        // Closed before the message was sent. Without a controller, it is not being sent now either.
        if (!controllers.has(id)) updateMessage(chat.id, id, () => ({ status: 'failed', error: 'Not sent.' }));
        continue;
      }
      const controller = controllers.get(id) ?? new AbortController();
      controllers.set(id, controller);
      pickingUp.add(id);
      void settle(chat.id, id, async () => (await connectionTo(chat.computerId)).resume(pending, controller.signal)).finally(
        () => pickingUp.delete(id),
      );
    }
  }
}
