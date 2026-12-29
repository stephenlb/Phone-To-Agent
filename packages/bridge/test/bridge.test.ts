import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResult,
  deriveDeviceKey,
  EventOpener,
  fromBase64Url,
  generateKeyPair,
  openResult,
  randomBytes,
  randomId,
  sealRequest,
  toBase64Url,
} from '@phone-to-agent/protocol';
import { adapters, type AgentConfig } from '../src/agents/index.ts';
import { extractReply } from '../src/agents/terminal.ts';
import { BridgeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2a-test-')));
after(() => rmSync(root, { recursive: true, force: true }));
const fake = join(import.meta.dirname, 'fake-agent.js');
const never = new AbortController().signal;

function setup(agents: AgentConfig[] = [{ id: 'echo', name: 'Echo', type: 'custom', cwd: root, command: fake }]) {
  const store = new Store(mkdtempSync(join(root, 'home-')));
  store.writeConfig({ agentName: 'a', apiKey: 'bk_test', computerName: 'Mac', agents });
  const device = { id: randomId(), name: 'Phone', key: toBase64Url(randomBytes(32)), pairedAt: 'now' };
  store.writeDevice(device);
  const server = new BridgeServer(store);
  const call = async (request: BridgeRequest, options: { from?: { id: string; key: string }; signal?: AbortSignal } = {}) => {
    const from = options.from ?? device;
    const key = fromBase64Url(from.key);
    const { requestId, envelope } = sealRequest(key, from.id, request);
    const opener = new EventOpener(key, requestId);
    const events: BridgeEvent[] = [];
    const chunks = await server.handle(envelope, options.signal ?? never, (event) => events.push(opener.open(event)!));
    return { result: openResult(key, requestId, chunks), events, envelope };
  };
  return { store, server, device, call };
}

type Chat = Extract<BridgeResult, { op: 'chat' }>;

test('stored secrets are owner-only', () => {
  const { store } = setup();
  assert.equal(statSync(store.dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(store.dir, 'config.json')).mode & 0o777, 0o600);
});

test('pairing: claims once, replaces the key, and gives nothing else to a pairing code', async () => {
  const { store, call } = setup();
  const pending = { id: randomId(), name: 'Pending', key: toBase64Url(randomBytes(32)), pendingUntil: Date.now() + 60_000 };
  store.writeDevice(pending);
  assert.deepEqual((await call({ op: 'info' }, { from: pending })).result, { ok: false, error: 'Unexpected request.' });

  const own = generateKeyPair();
  const claim = { op: 'claim', publicKey: toBase64Url(own.publicKey), deviceName: 'Pixel' } as const;
  const { result } = await call(claim, { from: pending });
  assert.ok(result.ok && result.op === 'claim');
  const key = deriveDeviceKey(own.secretKey, fromBase64Url(result.publicKey), fromBase64Url(pending.key));
  const paired = { id: pending.id, key: toBase64Url(key) };
  assert.ok((await call({ op: 'info' }, { from: paired })).result.ok);
  assert.equal((await call(claim, { from: paired })).result.ok, false);
  await assert.rejects(call(claim, { from: pending }), /decrypted/);
});

test('expired codes, unknown and revoked phones, and replays are refused', async () => {
  const { store, server, device, call } = setup();
  const expired = { id: randomId(), name: 'x', key: toBase64Url(randomBytes(32)), pendingUntil: Date.now() - 1 };
  store.writeDevice(expired);
  await assert.rejects(call({ op: 'info' }, { from: expired }), /expired/);
  await assert.rejects(call({ op: 'info' }, { from: { id: randomId(), key: device.key } }), /not paired/);

  const { envelope } = await call({ op: 'info' });
  await assert.rejects(server.handle(envelope, never, () => {}), /Duplicate/);
  await assert.rejects(new BridgeServer(new Store(store.dir)).handle(envelope, never, () => {}), /Duplicate/);

  store.removeDevice(device.id);
  await assert.rejects(call({ op: 'info' }), /not paired/);
});

test('a conversation keeps its session, across restarts, and belongs to one phone', async () => {
  const { store, call } = setup([{ id: 'c', name: 'C', type: 'claude', cwd: root, command: fake }]);
  store.writeConfig({ ...store.readConfig(), agents: [{ id: 'c', name: 'C', type: 'custom', cwd: root, command: fake }] });
  const first = (await call({ op: 'chat', agentId: 'c', text: 'env' })).result as Chat;
  const again = (await call({ op: 'chat', agentId: 'c', text: 'env', conversationId: first.conversationId })).result as Chat;
  const [a, b] = [JSON.parse(first.text), JSON.parse(again.text)];
  assert.deepEqual([a.isNew, b.isNew], ['1', '0']);
  assert.equal(a.id, b.id);
  assert.equal(a.key, null, 'the API key must not reach agents');
  assert.equal(new Store(store.dir).readConversation(first.conversationId)?.session, a.id);

  const other = { id: randomId(), name: 'Other', key: toBase64Url(randomBytes(32)) };
  store.writeDevice(other);
  const stolen = await call({ op: 'chat', agentId: 'c', text: 'x', conversationId: first.conversationId }, { from: other });
  assert.match((stolen.result as { error: string }).error, /no longer has this conversation/);
});

test('failures reach the phone with the conversation id', async () => {
  const { call } = setup();
  const { result } = await call({ op: 'chat', agentId: 'echo', text: 'fail' });
  assert.ok(!result.ok && result.error === 'boom' && result.conversationId);
  const missing = await call({ op: 'chat', agentId: 'nope', text: 'x' });
  assert.match((missing.result as { error: string }).error, /no longer set up/);
});

test('stopping kills the agent; a busy conversation refuses a second message', async () => {
  const { call } = setup();
  const pidFile = join(root, 'pid');
  const controller = new AbortController();
  const first = (await call({ op: 'chat', agentId: 'echo', text: 'hi' })).result as Chat;
  const { conversationId } = first;
  const running = call({ op: 'chat', agentId: 'echo', text: `hang ${pidFile}`, conversationId }, { signal: controller.signal });
  while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8')) await sleep(20);
  const second = await call({ op: 'chat', agentId: 'echo', text: 'x', conversationId });
  assert.match((second.result as { error: string }).error, /still working/);
  controller.abort();
  assert.deepEqual((await running).result, { ok: false, error: 'Stopped.' });
  assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), /ESRCH/);
});

async function runAdapter(agent: Partial<AgentConfig> & Pick<AgentConfig, 'type'>, text: string, session?: string) {
  const events: BridgeEvent[] = [];
  const sessions: string[] = [];
  const reply = await adapters[agent.type]({ id: 'x', name: 'X', cwd: root, command: fake, ...agent }, {
    text, session, signal: never,
    onEvent: (event) => events.push(event),
    onSession: (id) => sessions.push(id),
  });
  const live = events.map((event) => (event.type === 'delta' ? event.text : '')).join('');
  const tools = events.flatMap((event) => (event.type === 'tool' ? [`${event.name}: ${event.detail}`] : []));
  return { reply, live, tools, session: sessions.at(-1) };
}

// The fake prints Claude's format when its first argument is "claude", so wrap the real arguments.
const viaNode = (kind: string) => ({ command: process.execPath, args: [fake, kind] });

test('claude', async () => {
  // Real flags come first for Claude, so check them through a shell wrapper.
  const agent = { type: 'claude', command: join(import.meta.dirname, 'fake-claude.sh') } as const;
  const first = await runAdapter(agent, 'hi');
  assert.equal(first.reply, 'Looking.\n\nhi via claude-session');
  assert.equal(first.live, first.reply);
  assert.equal(first.session, 'claude-session');
  assert.equal(first.tools[0], 'Bash: ls');
  assert.match(first.tools[1]!, /Write was blocked/);
  assert.match((await runAdapter(agent, 'hi', 'abc')).reply, /via abc$/);
  await assert.rejects(runAdapter({ ...agent, args: ['--fail'] }, 'hi'), /Credit balance/);
});

test('codex', async () => {
  const first = await runAdapter({ type: 'codex' }, 'hi');
  assert.equal(first.reply, 'One.\n\nhi via codex-session');
  assert.deepEqual(first.tools, ['shell: ls']);
  assert.match((await runAdapter({ type: 'codex', args: ['--sandbox', 'read-only'] }, 'hi', 'abc')).reply, /via abc$/);
  await assert.rejects(runAdapter({ type: 'codex' }, 'fail'), /model not found/);
});

test('opencode', async () => {
  const first = await runAdapter({ type: 'opencode' }, 'hi');
  assert.deepEqual([first.reply, first.session, first.tools], ['hi via ses_1', 'ses_1', ['read: a.txt']]);
  assert.equal((await runAdapter({ type: 'opencode' }, 'hi', 'abc')).reply, 'hi via abc');
});

test('pi and omp', async () => {
  for (const type of ['pi', 'omp'] as const) {
    const first = await runAdapter({ type }, 'hi');
    assert.equal(first.reply, `hi via ${first.session}`);
    assert.deepEqual(first.tools, ['bash: ls']);
    assert.equal((await runAdapter({ type }, 'hi', 'abc')).reply, 'hi via abc');
  }
});

test('custom: text and JSON lines', async () => {
  assert.equal((await runAdapter({ type: 'custom' }, 'héllo')).reply, 'echo: héllo');
  const json = await runAdapter({ type: 'custom', output: 'jsonl', ...viaNode('jsonl') }, 'x');
  assert.deepEqual([json.reply, json.tools], ['Hello \u2028 there', ['lookup: x']]);
  await assert.rejects(runAdapter({ type: 'custom', command: '/nope' }, 'x'), /Is it installed/);
});

test('terminal screens: keeps only the new reply', () => {
  const before = ['Welcome', '', '> ', 'model: x'];
  const after = ['Welcome', '', '> fix the bug', '', 'Fixed it.', 'See a.ts', '', '> ', 'model: x'];
  assert.equal(extractReply(before, after, 'fix the bug'), 'Fixed it.\nSee a.ts');
});
