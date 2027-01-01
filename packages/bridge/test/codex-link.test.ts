import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { WebSocketServer } from 'ws';
import { adapters } from '../src/agents/index.ts';
import { findSession, listSessions } from '../src/agents/sessions.ts';
import { listLoaded } from '../src/codex-link.ts';

const skip = process.platform === 'win32';
// Short, because the path of a socket must be.
const home = mkdtempSync(join(tmpdir(), 'p2a-'));
const fake = join(import.meta.dirname, 'fake-agent.js');
const agent = { id: 'codex', name: 'Codex', type: 'codex' as const, cwd: home, command: fake };
const session = randomUUID();
const never = new AbortController().signal;

/** Stands in for the background server of Codex. */
let status: { type: string; activeFlags?: string[] };
let takesInput: boolean;
let calls: [string, any][];
let hangs: boolean;
const http = createServer();
const server = new WebSocketServer({ server: http });
server.on('connection', (socket) => {
  const notify = (method: string, params: object) => socket.send(JSON.stringify({ method, params: { threadId: session, ...params } }));
  let joined = false;
  socket.on('message', (data) => {
    const { id, method, params } = JSON.parse(String(data));
    if (id === undefined) return;
    const answer = (result: unknown) => socket.send(JSON.stringify({ id, result }));
    if (!/^(initialize|thread\/(loaded\/list|read))$/.test(method)) calls.push([method, params]);
    if (method === 'thread/loaded/list') answer({ data: [session], nextCursor: null });
    else if (method === 'thread/read') answer({ thread: { id: session, status, canAcceptDirectInput: takesInput } });
    else if (method === 'thread/turns/list') answer({ data: [{ id: 't1', status: 'inProgress' }] });
    else if (method === 'turn/start') {
      notify('turn/started', { turn: { id: 't1' } }); // may come before the answer
      answer({ turn: { id: 't1' } });
      notify('thread/status/changed', { status: { type: 'active', activeFlags: [] } });
      if (!joined || hangs) return;
      notify('item/agentMessage/delta', { turnId: 'other', delta: 'not this' });
      notify('item/started', { turnId: 't1', item: { type: 'commandExecution', command: 'ls' } });
      notify('item/agentMessage/delta', { turnId: 't1', delta: 'On' });
      notify('item/agentMessage/delta', { turnId: 't1', delta: 'e.' });
      notify('item/completed', { turnId: 't1', item: { type: 'agentMessage', text: 'One.' } });
      notify('item/completed', { turnId: 't1', item: { type: 'agentMessage', text: 'Two.' } });
      const failed = params.input[0].text === 'fail';
      notify('turn/completed', { turn: { id: 't1', status: failed ? 'failed' : 'completed', error: failed ? { message: 'no model' } : null } });
    } else {
      if (method === 'thread/resume') joined = true;
      answer({});
    }
  });
});

before(async () => {
  if (skip) return;
  process.env.CODEX_HOME = home;
  mkdirSync(join(home, 'app-server-control'));
  mkdirSync(join(home, 'sessions'));
  writeFileSync(join(home, 'sessions', `rollout-2026-01-01T00-00-00-${session}.jsonl`), [
    { type: 'session_meta', payload: { cwd: home } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] } },
  ].map((record) => JSON.stringify(record)).join('\n'));
  await new Promise<void>((resolve) => http.listen(join(home, 'app-server-control', 'app-server-control.sock'), resolve));
});
beforeEach(() => {
  status = { type: 'idle' };
  takesInput = true;
  calls = [];
  hangs = false;
});
after(() => {
  delete process.env.CODEX_HOME;
  for (const client of server.clients) client.terminate();
  http.close();
  rmSync(home, { recursive: true, force: true });
});

const turn = (text: string, signal = never) => {
  const events: unknown[] = [];
  const onEvent = (event: unknown) => void events.push(event);
  const askApproval = async () => false;
  // `fork` as the bridge sets it for a session that is open.
  const reply = adapters.codex(agent, { text, session, fork: true, signal, onEvent, onSession: () => {}, askApproval });
  return { events, reply };
};

test('codex: an open session takes messages and stops, in any terminal', { skip }, async () => {
  const [listed] = await listSessions([agent], new Set());
  assert.deepEqual([listed?.id, listed?.state, listed?.canType], [session, 'open', true]);
  const { link } = await findSession(agent, session);
  await link!.send('!hi\nthere');
  assert.deepEqual(calls, [['turn/start', { threadId: session, input: [{ type: 'text', text: '!hi\nthere', text_elements: [] }] }]]);
  calls = [];
  await link!.stop();
  assert.deepEqual(calls.at(-1), ['turn/interrupt', { threadId: session, turnId: 't1' }]);
});

test('codex: shows what an open session does', { skip }, async () => {
  const state = async () => (await findSession(agent, session)).state;
  status = { type: 'active', activeFlags: [] };
  assert.equal(await state(), 'working');
  status = { type: 'active', activeFlags: ['waitingOnApproval'] };
  assert.equal(await state(), 'waiting');
  status = { type: 'notLoaded' };
  assert.equal(await state(), 'closed');
  status = { type: 'idle' };
  takesInput = false;
  assert.equal((await findSession(agent, session)).link, undefined);
});

test('codex: a chat goes on in the open session, not in a copy', { skip }, async () => {
  const { events, reply } = turn('hi');
  assert.equal(await reply, 'One.\n\nTwo.');
  assert.deepEqual(events[0], { type: 'tool', name: 'shell', detail: 'ls' });
  await assert.rejects(turn('fail').reply, /no model/);
  status = { type: 'active', activeFlags: [] };
  await assert.rejects(turn('hi').reply, /busy/);
});

test('codex: stopping a chat stops the open session', { skip }, async () => {
  hangs = true;
  const controller = new AbortController();
  const { reply } = turn('hi', controller.signal);
  setTimeout(() => controller.abort(), 200);
  await assert.rejects(reply);
  assert.equal(calls.at(-1)![0], 'turn/interrupt');
});

test('codex: without the server, it runs by itself', { skip }, async () => {
  process.env.CODEX_HOME = join(home, 'elsewhere');
  try {
    assert.equal((await listLoaded()).size, 0);
    assert.match(await turn('hi').reply, /via copy-of-/);
  } finally {
    process.env.CODEX_HOME = home;
  }
});
