/** App state: paired computers and chats. Kept in memory, saved encrypted. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  type ChatResult,
  Connection,
  type Credentials,
  DetachedError,
  OfflineError,
  pairWithCode,
  type PendingRequest,
  StoppedError,
} from '@phone-to-agent/client';
import {
  type AgentInfo,
  type Approval,
  type BridgeEvent,
  type QueuedMessage,
  type SessionInfo,
  type SessionState,
  type ToolUse,
  decodePairingCode,
  fromBase64Url,
  openLocal,
  randomBytes,
  randomId,
  sealLocal,
  toBase64Url,
} from '@phone-to-agent/protocol';
import * as Device from 'expo-device';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { noticeApprovals, noticeSession } from './attention';
import { showError } from './dialogs';
import { deleteSecret, getSecret, setSecret } from './secrets';

export interface Computer {
  /** The device id this phone has on that computer. */
  id: string;
  name: string;
  agents: AgentInfo[];
  /** It takes messages while an agent works. Computers with an older version do not. */
  canQueue?: boolean;
  /** It can send a picture of its screen. */
  canScreenshot?: boolean;
  /** It takes pictures with messages. */
  canAttach?: boolean;
  /** The computer that brought it here, until the user has seen the notice. */
  addedBy?: string;
}

export interface Message {
  id: string;
  role: 'user' | 'agent';
  text: string;
  tools: ToolUse[];
  /** Small versions of the attached pictures, as data links. */
  pictures?: string[];
  status: 'working' | 'done' | 'failed';
  error?: string;
  /** Set while the computer works on it, to pick up the reply after a restart. */
  pending?: PendingRequest;
  /** What the agent is waiting for permission to do. */
  approvals?: Approval[];
  /** It waits until the agent is done with the earlier messages. */
  isQueued?: boolean;
}

export interface AttachedSession {
  id: string;
  title: string;
  state: SessionState;
  /** Messages go into the terminal in which it is open. */
  canType: boolean;
  /** The chat shows what happens on the computer, until a message from the phone goes elsewhere. */
  isFollowing: boolean;
  /** Messages from this phone that wait on the computer until the agent is done. */
  queued?: QueuedMessage[];
  error?: string;
}

export interface Chat {
  id: string;
  computerId: string;
  agentId: string;
  agentName: string;
  conversationId?: string;
  /** Set if the chat continues a session that was started on the computer. */
  session?: AttachedSession;
  updatedAt: number;
  messages: Message[];
}

interface State {
  ready: boolean;
  computers: Computer[];
  chats: Record<string, Chat>;
  /** By computer id. Missing while unknown. */
  online: Record<string, boolean>;
  /** Sessions that are open on a computer now, by computer id. */
  openSessions: Record<string, SessionInfo[]>;
}

let state: State = { ready: false, computers: [], chats: {}, online: {}, openSessions: {} };
const listeners = new Set<() => void>();

function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/** Renders again only if what `select` returns is another value. Every piece of a live reply changes the state. */
export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => select(state),
    () => select(state),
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
    failUnsentMessages();
    const resume = () => {
      checkProgress();
      if (openChatId) void followSession(openChatId);
      // Failures show up as "Offline" in the list.
      for (const { id } of state.computers) refreshComputer(id).catch(() => {});
    };
    resume();
    setInterval(checkSessions, WATCH_MS);
    AppState.addEventListener('change', (status) => {
      // Live connections do not survive the background.
      if (status === 'background') {
        for (const { detach } of live.values()) detach.abort();
        for (const hold of holds.values()) hold.abort();
      }
      if (status === 'active') {
        resume();
        checkSessions();
      }
    });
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

export async function pairComputer(code: string, addedBy?: string): Promise<void> {
  const { credentials, name, agents } = await pairWithCode(code, Device.deviceName ?? Device.modelName ?? 'Phone');
  await setSecret(`computer.${credentials.deviceId}`, JSON.stringify(credentials));
  setState({ computers: [...state.computers, { id: credentials.deviceId, name, agents, addedBy }], online: { ...state.online, [credentials.deviceId]: true } });
  await saveComputers();
  refreshComputer(credentials.deviceId).catch(() => {}); // fetches keys, so that the first message goes out faster
}

export async function dismissNotice(id: string): Promise<void> {
  setState({ computers: state.computers.map((computer) => (computer.id === id ? { ...computer, addedBy: undefined } : computer)) });
  await saveComputers();
}

/** Ids from pairing codes. Each is tried once, unless there is no connection. */
const accepting = new Set<string>();

/** Pairs with computers that the user added from another computer, without showing a code. */
async function acceptInvitations(from: string, codes: string[]): Promise<void> {
  for (const code of codes) {
    const { agentName, computerName, deviceId } = decodePairingCode(code);
    if (accepting.has(deviceId)) continue;
    accepting.add(deviceId);
    try {
      const known = await Promise.all(state.computers.map(({ id }) => getSecret(`computer.${id}`)));
      const isKnown = known.some((secret) => secret && (JSON.parse(secret) as Credentials).agentName === agentName);
      if (!isKnown) await pairComputer(code, state.computers.find(({ id }) => id === from)?.name);
    } catch (error) {
      if (error instanceof OfflineError || error instanceof TypeError) {
        accepting.delete(deviceId);
        continue;
      }
      showError(`Could not add ${computerName}`, error);
    }
    // If this fails, the computer offers it again, and it is known by then.
    await connectionTo(from).then((connection) => connection.finishInvitation(deviceId)).catch(() => {});
  }
}

export async function refreshComputer(id: string): Promise<void> {
  let info;
  try {
    info = await (await connectionTo(id)).info();
  } catch (error) {
    setState({ online: { ...state.online, [id]: false } });
    throw error;
  }
  const { computerName: name, agents, canQueue, canScreenshot, canAttach } = info;
  setState({
    computers: state.computers.map((computer) => (computer.id === id ? { ...computer, name, agents, canQueue, canScreenshot, canAttach } : computer)),
    online: { ...state.online, [id]: true },
  });
  await saveComputers();
}

/** A picture of a computer's screen. It is not stored on the phone. */
export async function takeScreenshot(id: string, display?: number) {
  return (await connectionTo(id)).screenshot(display);
}

/** Sends a picture, a JPEG in base64, ahead of the message it belongs to. Returns its id. */
export async function uploadPicture(computerId: string, picture: string): Promise<string> {
  return (await connectionTo(computerId)).attach(picture);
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
  for (const chat of removed) stopChat(chat.id);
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

export type Activity = 'permission' | 'working' | 'idle';

export function chatActivity(chat: Chat): Activity {
  const working = workingMessages(chat);
  if (working.length === 0) return 'idle';
  return working.some((message) => message.approvals?.length) ? 'permission' : 'working';
}

/** What the agent works on, followed by what waits in the queue. */
const workingMessages = (chat: Chat) => chat.messages.filter((message) => message.status === 'working');

/** What the list of chats shows. */
export interface ChatSummary {
  id: string;
  computerId: string;
  agentId: string;
  agentName: string;
  title: string;
  updatedAt: number;
  activity: Activity;
}

const summaries = new WeakMap<Chat, ChatSummary>();
let recent: ChatSummary[] = [];

/** Chats with messages, the latest first. The same array and items as before, unless something in them changed. */
export function recentChats({ chats }: State): ChatSummary[] {
  const next = Object.values(chats)
    .filter((chat) => chat.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((chat) => {
      let summary = summaries.get(chat);
      if (!summary) {
        const { id, computerId, agentId, agentName, updatedAt } = chat;
        const title = chat.session?.title ?? (chat.messages[0]!.text || 'Picture');
        const fresh: ChatSummary = { id, computerId, agentId, agentName, title, updatedAt, activity: chatActivity(chat) };
        const before = recent.find((other) => other.id === id);
        summary = before && isSame(before, fresh) ? before : fresh;
        summaries.set(chat, summary);
      }
      return summary;
    });
  if (next.length !== recent.length || next.some((summary, index) => summary !== recent[index])) recent = next;
  return recent;
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createChat(computerId: string, agent: AgentInfo): string {
  const id = randomId();
  const chat: Chat = { id, computerId, agentId: agent.id, agentName: agent.name, updatedAt: Date.now(), messages: [] };
  setState({ chats: { ...state.chats, [id]: chat } });
  return id; // saved with its first message
}

export async function listSessions(computerId: string): Promise<SessionInfo[]> {
  const { sessions, invitations } = await (await connectionTo(computerId)).sessions();
  if (invitations?.length) void acceptInvitations(computerId, invitations);
  return sessions;
}

/** Returns the chat for a session, and creates it if needed. */
export function openSession(computerId: string, agent: AgentInfo, { id, title, state: sessionState, canType }: SessionInfo): string {
  const existing = Object.values(state.chats).find(
    (chat) => chat.computerId === computerId && chat.session?.id === id && chat.session.isFollowing,
  );
  if (existing) return existing.id;
  const chatId = createChat(computerId, agent);
  updateChat(chatId, () => ({ session: { id, title, state: sessionState, canType, isFollowing: true } }));
  return chatId;
}

const WATCH_MS = 15_000;

/** Updates the lists of open sessions. This also runs regularly on every screen, to notice terminals that need the user. */
export function checkSessions(): void {
  if (AppState.currentState === 'background') return;
  for (const { id } of state.computers) {
    if (state.online[id] === false) continue;
    listSessions(id)
      .then((sessions) => {
        const open = sessions.filter((session) => session.state !== 'closed');
        setState({ openSessions: { ...state.openSessions, [id]: open } });
        // The chat on screen looks at its session more often, so this could be older.
        const shown = openChatId ? state.chats[openChatId]?.session : undefined;
        for (const session of open) if (!shown?.isFollowing || session.id !== shown.id) noticeSession(id, session.id, session.state);
      })
      .catch(() => {}); // the computer is shown as offline
  }
}

/** Sends a message to the terminal in which the session of a chat is open. It waits there while the agent works. */
export async function typeInSession(chatId: string, text: string, attachments?: string[]): Promise<void> {
  const chat = state.chats[chatId];
  if (!chat?.session) return;
  const canQueue = state.computers.find(({ id }) => id === chat.computerId)?.canQueue;
  await (await connectionTo(chat.computerId)).type(chat.agentId, chat.session.id, text, canQueue, attachments);
  followNow();
}

/** Takes back a message that waits for the terminal, or dismisses one that could not be delivered. */
export async function unqueueInSession(chatId: string, messageId: string): Promise<void> {
  const chat = state.chats[chatId];
  if (!chat?.session) return;
  await (await connectionTo(chat.computerId)).unqueue(chat.session.id, messageId);
  updateChat(chatId, ({ session }) => ({ session: session && { ...session, queued: session.queued?.filter(({ id }) => id !== messageId) } }));
}

export async function interruptSession(chatId: string): Promise<void> {
  const chat = state.chats[chatId];
  if (!chat?.session) return;
  await (await connectionTo(chat.computerId)).interrupt(chat.agentId, chat.session.id);
  followNow();
}

const FOLLOW_MS = 4000;
const FOLLOW_ACTIVE_MS = 1500;
/** When the computer itself waits for news. An agent that writes all the time should not cause requests all the time. */
const FOLLOW_HELD_MS = 500;
/** An answer that took this long was held back, and not refused because too many wait. */
const HELD_AFTER_MS = 5000;
/** Requests that may be waiting for news from a session, by chat id. */
const holds = new Map<string, AbortController>();
const following = new Set<string>();
/** Skips the pause before the next look at the session. */
let followNow = () => {};

/** Shows what happens in a session on the computer, while its chat is on screen. */
async function followSession(chatId: string): Promise<void> {
  if (following.has(chatId)) return;
  following.add(chatId);
  const current = () => {
    const chat = state.chats[chatId];
    const isShown = openChatId === chatId && AppState.currentState !== 'background';
    return isShown && chat?.session?.isFollowing ? { chat, session: chat.session } : undefined;
  };
  let known: number | undefined;
  let seen: string | undefined;
  let isSaved = true;
  for (let shown = current(); shown; shown = current()) {
    let update: Partial<Chat>;
    let session: Partial<AttachedSession>;
    let isHeld = false;
    const hold = new AbortController();
    holds.set(chatId, hold);
    const askedAt = Date.now();
    try {
      const { chat } = shown;
      const history = await (await connectionTo(chat.computerId)).history(chat.agentId, shown.session.id, known, seen, hold.signal);
      isHeld = history.version !== undefined && (history.version !== seen || Date.now() - askedAt > HELD_AFTER_MS);
      seen = history.version;
      known = history.updatedAt;
      // Between two messages in the queue, the agent is done for a moment only.
      const goesOn = history.state === 'open' && history.queued?.some(({ error }) => !error);
      noticeSession(chat.computerId, shown.session.id, goesOn ? 'working' : history.state);
      session = { state: history.state, canType: history.canType, queued: history.queued, error: undefined };
      const messages = history.messages?.map((item, index): Message => {
        const message: Message = { ...item, id: `history-${index}`, status: 'done' };
        const before = state.chats[chatId]?.messages[index];
        return before && isSame(before, message) ? before : message; // so that it is not rendered again
      });
      update = messages ? { messages, updatedAt: history.updatedAt } : {};
    } catch (error) {
      if (error instanceof DetachedError) continue; // the chat is no longer on screen, or is again
      seen = undefined;
      update = {};
      session = { error: error instanceof Error ? error.message : String(error) };
    }
    // The user may have sent a message in the meantime. Then the chat goes its own way.
    if (state.chats[chatId]?.session?.isFollowing) {
      updateChat(chatId, (chat) => ({ ...update, session: { ...chat.session!, ...session } }));
      if (update.messages) isSaved = false;
      // Encrypting a long chat takes a while, and there is more to come.
      if (!isSaved && session.state !== 'working') {
        isSaved = true;
        void saveChat(chatId);
      }
    }
    await new Promise<void>((resolve) => {
      followNow = resolve;
      const isActive = (session.state === 'working' && session.canType) || session.queued?.length;
      setTimeout(resolve, isHeld ? FOLLOW_HELD_MS : isActive ? FOLLOW_ACTIVE_MS : FOLLOW_MS);
    });
  }
  if (!isSaved) void saveChat(chatId);
  holds.delete(chatId);
  following.delete(chatId);
}

export async function deleteChat(id: string): Promise<void> {
  stopChat(id);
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

interface Live {
  chatId: string;
  /** Stops the agent. */
  stop: AbortController;
  /** Closes the connection only. */
  detach: AbortController;
}

/** Messages with a live connection, by message id. The other working messages are checked by polling. */
const live = new Map<string, Live>();

let openChatId: string | undefined;

/** Only the chat on screen stays connected, because phones allow few connections at a time. */
export function setOpenChat(id: string | undefined): void {
  openChatId = id;
  for (const { chatId, detach } of live.values()) if (chatId !== id) detach.abort();
  for (const [chatId, hold] of holds) if (chatId !== id) hold.abort();
  checkProgress();
  if (id) void followSession(id);
}

/** Another chat may have taken its place on the screen already. */
export function leaveChat(id: string): void {
  if (openChatId === id) setOpenChat(undefined);
}

/** Stops the agent if it is working on this chat, and empties the queue. */
export function stopChat(chatId: string): void {
  const chat = state.chats[chatId];
  // From the back, so that none starts because the one before it has ended.
  if (chat) for (const message of workingMessages(chat).reverse()) stopMessage(chatId, message.id);
}

/** Stops what the agent is working on. It then goes on with the next message in the queue. */
export function stopCurrent(chatId: string): void {
  const chat = state.chats[chatId];
  const current = chat && workingMessages(chat)[0];
  if (current) stopMessage(chatId, current.id);
}

/** Stops the work on one message, or takes it out of the queue. */
export function stopMessage(chatId: string, messageId: string): void {
  const chat = state.chats[chatId];
  const message = findMessage(chatId, messageId);
  if (!chat || message?.status !== 'working') return;
  const connected = live.get(messageId);
  if (connected) connected.stop.abort();
  else if (message.pending) {
    const { pending } = message;
    connectionTo(chat.computerId)
      .then((connection) => connection.cancel(pending))
      .then(checkProgress)
      .catch((error) => showError('Could not stop the agent', error));
  }
}

/**
 * By chat id: whether the computer got the last message. The next one is sent only then, because they
 * could overtake each other, and because it may make no sense without the one before it.
 */
const received = new Map<string, Promise<boolean>>();

/** If the agent is still working on earlier messages, the computer keeps this one until it is done. */
export function sendMessage(chatId: string, text: string, pictures: { id: string; preview: string }[] = []): void {
  const chat = state.chats[chatId];
  if (!chat) return;
  const isQueued = workingMessages(chat).length > 0;
  const question: Message = { id: randomId(), role: 'user', text, tools: [], status: 'done' };
  if (pictures.length > 0) question.pictures = pictures.map(({ preview }) => preview);
  const answer: Message = { id: randomId(), role: 'agent', text: '', tools: [], status: 'working', isQueued };
  const session = chat.session && { ...chat.session, isFollowing: false };
  updateChat(chatId, () => ({ updatedAt: Date.now(), messages: [...chat.messages, question, answer], session }));
  holds.get(chatId)?.abort(); // it no longer follows the session

  const { stop, detach } = { stop: new AbortController(), detach: new AbortController() };
  // There is nothing to see live while it waits, and connections are scarce. Polling shows when it starts.
  if (isQueued) detach.abort();
  live.set(answer.id, { chatId, stop, detach });
  void saveChat(chatId);

  const previous = isQueued ? received.get(chatId) : undefined;
  let setReceived = (_: boolean) => {};
  received.set(chatId, new Promise((resolve) => (setReceived = resolve)));
  void settle(chatId, answer.id, async () => {
    try {
      if ((await previous) === false) throw new Error('Not sent, because the message before it did not arrive.');
      if (stop.signal.aborted) throw new StoppedError();
      const connection = await connectionTo(chat.computerId);
      const conversationId = state.chats[chatId]?.conversationId;
      const result = await connection.chat({
        agentId: chat.agentId,
        text,
        conversationId,
        // The id of the chat will do. With it, this can be sent before the first reply.
        newConversationId: conversationId ? undefined : chat.id,
        sessionId: conversationId ? undefined : chat.session?.id,
        attachments: pictures.length > 0 ? pictures.map(({ id }) => id) : undefined,
        signal: stop.signal,
        detach: detach.signal,
        onSent: (pending) => {
          updateMessage(chatId, answer.id, () => ({ pending }));
          void saveChat(chatId);
        },
        onReceived: () => setReceived(true),
        onEvent: isQueued ? undefined : (event) => showEvent(chatId, answer.id, event),
      });
      setReceived(result.ok || !result.isKeyUnknown);
      return result;
    } catch (error) {
      // Only the first call counts, so this is about messages that were not acknowledged. Those that the user stopped do
      // not hold up the others.
      setReceived(error instanceof StoppedError);
      throw error;
    }
  });
}

function showEvent(chatId: string, messageId: string, event: BridgeEvent): void {
  if (event.type === 'approval') noticeApprovals([event.approval]);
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
    live.delete(messageId);
    // Losing the connection does not stop the agent, so keep checking on it.
    const goesOn = error instanceof DetachedError || error instanceof TypeError; // fetch throws TypeError when offline
    if (goesOn && findMessage(chatId, messageId)?.pending) return checkProgress();
    outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
  live.delete(messageId);
  if (findMessage(chatId, messageId)?.status !== 'working') return;
  updateMessage(chatId, messageId, () => ({ ...outcome, pending: undefined, approvals: undefined, isQueued: undefined }));
  updateChat(chatId, (chat) => ({ updatedAt: Date.now(), conversationId: conversationId ?? chat.conversationId }));
  checkProgress(); // the next message in the queue starts now
  await saveChat(chatId);
}

/** For messages that were still being sent when the app was closed. */
function failUnsentMessages(): void {
  for (const chat of Object.values(state.chats)) {
    for (const { id, status, pending } of chat.messages) {
      if (status !== 'working') continue;
      if (!pending) updateMessage(chat.id, id, () => ({ status: 'failed', error: 'Not sent.' }));
      // Sent by a version of the app that did not have a key per message.
      else if (!pending.secretKey) updateMessage(chat.id, id, () => ({ status: 'failed', error: 'The app was updated. Please send this again.' }));
    }
  }
}

const OPEN_CHAT_POLL_MS = 1500;
const BACKGROUND_POLL_MS = 5000;

/** Messages that have ended and whose outcome is being fetched. */
const settling = new Set<string>();

/** Running polls by computer id. Calling the function skips the current pause. */
const polls = new Map<string, () => void>();

/** Checks on working messages without a live connection, now and then regularly until they are done. */
function checkProgress(): void {
  for (const { id } of state.computers) {
    const hurry = polls.get(id);
    if (hurry) hurry();
    else void poll(id);
  }
}

async function poll(computerId: string): Promise<void> {
  let again = false;
  let wake = () => {};
  polls.set(computerId, () => {
    again = true;
    wake();
  });
  for (;;) {
    const waiting = Object.values(state.chats).flatMap((chat) => {
      if (chat.computerId !== computerId) return [];
      return workingMessages(chat).flatMap(({ id, pending, isQueued }) =>
        pending && !live.has(id) && !settling.has(id) ? [{ chatId: chat.id, id, pending, isQueued }] : [],
      );
    });
    if (waiting.length === 0 || AppState.currentState === 'background') {
      polls.delete(computerId);
      return;
    }
    again = false;
    const open = waiting.find(({ chatId }) => chatId === openChatId);
    try {
      const connection = await connectionTo(computerId);
      const running = await connection.progress(waiting.map(({ pending }) => pending.requestId), open?.pending.requestId);
      for (const { chatId, id, pending } of waiting) {
        const progress = running.find(({ requestId }) => requestId === pending.requestId);
        if (!progress) {
          settling.add(id);
          void settle(chatId, id, () => connection.resume(pending)).finally(() => {
            settling.delete(id);
            checkProgress();
          });
        } else {
          const { text, tools, isQueued } = progress;
          const approvals = progress.approvals.filter((approval) => !answered.has(approval.id));
          noticeApprovals(approvals);
          updateMessage(chatId, id, (message) =>
            message.status === 'working' ? { approvals, isQueued, text: text ?? message.text, tools: tools ?? message.tools } : {},
          );
        }
      }
    } catch {
      // Offline for now. Try again.
    }
    if (!again) {
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, open && !open.isQueued ? OPEN_CHAT_POLL_MS : BACKGROUND_POLL_MS);
      });
    }
  }
}
