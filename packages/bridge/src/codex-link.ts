/**
 * Connects Codex sessions that are open in any terminal to the phone. Recent versions of Codex keep their
 * sessions in a background server, and each window is only a view of it. What is sent to that server shows
 * up in the window, as if it was typed there.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SessionState } from '@phone-to-agent/protocol';
import WebSocket from 'ws';
import { isWindows } from './windows.ts';
import { picturesIn } from './attachments.ts';

const TIMEOUT_MS = 5000;
const START_MS = 2000;

export const codexDir = () => process.env.CODEX_HOME ?? join(homedir(), '.codex');
const socketPath = () => join(codexDir(), 'app-server-control', 'app-server-control.sock');

type Listener = (method: string, params: any) => void;

interface Server {
  call(method: string, params: unknown): Promise<any>;
  /** Hears everything from now on. */
  listen(listener: Listener): void;
  /** Rejects when the connection is lost. */
  lost: Promise<never>;
}

/** Undefined if the server does not run, as with older versions of Codex. */
async function connect(): Promise<{ server: Server; close: () => void } | undefined> {
  if (isWindows || !existsSync(socketPath())) return undefined;
  const socket = new WebSocket(`ws+unix://${socketPath()}:/`, { perMessageDeflate: false, handshakeTimeout: TIMEOUT_MS });
  const waiting = new Map<number, (message: any) => void>();
  const listeners: Listener[] = [];
  socket.on('message', (data) => {
    const message = JSON.parse(String(data));
    if (message.method) for (const listener of listeners) listener(message.method, message.params);
    else waiting.get(message.id)?.(message);
  });
  const lost = new Promise<never>((_, reject) => {
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('The connection to Codex was lost.')));
  });
  lost.catch(() => {}); // not everyone waits for this
  const opened = new Promise<void>((resolve) => socket.on('open', () => resolve()));
  let lastId = 0;
  const call = async (method: string, params: unknown) => {
    const id = ++lastId;
    let timer: NodeJS.Timeout | undefined;
    const answer = new Promise<any>((resolve, reject) => {
      waiting.set(id, resolve);
      timer = setTimeout(() => reject(new Error('Codex did not answer.')), TIMEOUT_MS);
    });
    try {
      socket.send(JSON.stringify({ id, method, params }));
      const { result, error } = await Promise.race([answer, lost]);
      if (error) throw new Error(error.message ?? 'Codex refused this.');
      return result;
    } finally {
      clearTimeout(timer);
      waiting.delete(id);
    }
  };
  try {
    await Promise.race([opened, lost]);
    await call('initialize', { clientInfo: { name: 'phone-to-agent', title: 'Phone to Agent', version: '0.1.0' }, capabilities: null });
    socket.send(JSON.stringify({ method: 'initialized' }));
  } catch {
    socket.terminate();
    return undefined; // the socket of a server that has ended, or one that speaks another language
  }
  return { server: { call, lost, listen: (listener) => void listeners.push(listener) }, close: () => socket.close() };
}

async function withServer<T>(use: (server: Server) => Promise<T>): Promise<T> {
  const connection = await connect();
  if (!connection) throw new Error('This session is no longer open on the computer.');
  try {
    return await use(connection.server);
  } finally {
    connection.close();
  }
}

export interface Loaded {
  state: SessionState;
  /** False for sessions that only take orders from another session. */
  takesMessages: boolean;
}

async function readThread(server: Server, session: string): Promise<Loaded | undefined> {
  const { thread } = await server.call('thread/read', { threadId: session });
  const { type, activeFlags = [] } = thread.status;
  if (type === 'notLoaded') return undefined;
  const state = type !== 'active' ? 'open' : activeFlags.length > 0 ? 'waiting' : 'working';
  return { state, takesMessages: thread.canAcceptDirectInput !== false };
}

/** The sessions that the server of Codex has open now. */
export async function listLoaded(): Promise<Map<string, Loaded>> {
  const found = new Map<string, Loaded>();
  const connection = await connect();
  if (!connection) return found;
  const { server, close } = connection;
  try {
    const { data } = await server.call('thread/loaded/list', {});
    await Promise.all(
      (data as string[]).map(async (id) => {
        const loaded = await readThread(server, id).catch(() => undefined); // closed in the meantime
        if (loaded) found.set(id, loaded);
      }),
    );
  } catch {
    // Then nothing is known to be open.
  } finally {
    close();
  }
  return found;
}

const startTurn = (server: Server, session: string, text: string) =>
  server.call('turn/start', { threadId: session, input: [{ type: 'text', text, text_elements: [] }, ...picturesIn(text).map((path) => ({ type: 'localImage', path }))] });

async function interrupt(server: Server, session: string): Promise<void> {
  const { data } = await server.call('thread/turns/list', { threadId: session, limit: 1, sortDirection: 'desc' });
  const [turn] = data;
  if (turn?.status === 'inProgress') await server.call('turn/interrupt', { threadId: session, turnId: turn.id });
}

export const sendToCodex = (session: string, text: string) =>
  withServer(async (server) => {
    const started = new Promise<void>((resolve) => {
      server.listen((method, params) => {
        if (method === 'thread/status/changed' && params.threadId === session && params.status.type === 'active') resolve();
      });
    });
    await startTurn(server, session, text);
    // So that the phone does not see it as idle right after this.
    await Promise.race([started, server.lost.catch(() => {}), sleep(START_MS, undefined, { ref: false })]);
  });

export const stopCodex = (session: string) => withServer((server) => interrupt(server, session));

/** Runs a turn in an open session, and reports everything that happens in it until it ends. */
export const runInCodex = (session: string, text: string, signal: AbortSignal, onEvent: Listener) =>
  withServer(async (server) => {
    signal.throwIfAborted();
    // Only those who joined a session hear what happens in it.
    await server.call('thread/resume', { threadId: session, excludeTurns: true });
    let turnId: string | undefined;
    const early: [string, any][] = [];
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const hear: Listener = (method, params) => {
      if (params?.threadId !== session) return;
      if (!turnId) return void early.push([method, params]);
      if ((params.turnId ?? params.turn?.id) !== turnId) return;
      onEvent(method, params);
      if (method === 'turn/completed') finish();
    };
    server.listen(hear);
    turnId = (await startTurn(server, session, text)).turn.id as string;
    for (const [method, params] of early) hear(method, params);
    let abort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      abort = () => {
        server.call('turn/interrupt', { threadId: session, turnId }).catch(() => {}).finally(() => reject(signal.reason));
      };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    try {
      await Promise.race([done, aborted, server.lost]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  });
