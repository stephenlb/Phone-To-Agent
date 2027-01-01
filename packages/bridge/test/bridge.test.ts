import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResult,
  deriveDeviceKey,
  fromBase64Url,
  generateKeyPair,
  randomBytes,
  randomId,
  ReplyOpener,
  sealRequest,
  toBase64Url,
} from '@phone-to-agent/protocol';
import { adapters, type AgentConfig } from '../src/agents/index.ts';
import { describeApproval } from '../src/agents/approval.ts';
import { extractReply } from '../src/agents/terminal.ts';
import { BridgeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2a-test-')));
after(() => rmSync(root, { recursive: true, force: true }));
const fake = join(import.meta.dirname, 'fake-agent.js');
const fakeClaude = join(import.meta.dirname, 'fake-claude.js');
const never = new AbortController().signal;

function setup(agents: AgentConfig[] = [{ id: 'echo', name: 'Echo', type: 'custom', cwd: root, command: fake }]) {
  const store = new Store(mkdtempSync(join(root, 'home-')));
  store.writeConfig({ agentName: 'a', apiKey: 'bk_test', computerName: 'Mac', agents });
  const device = { id: randomId(), name: 'Phone', key: toBase64Url(randomBytes(32)), pairedAt: 'now' };
  store.writeDevice(device);
  const server = new BridgeServer(store);
  type From = { id: string; key: string };
  /** Seals a request the way the app does: with a one-time key, unless it is one that fetches keys. */
  const seal = async (request: BridgeRequest, from: From = device) => {
    const key = fromBase64Url(from.key);
    let to: string | undefined;
    if (request.op !== 'claim' && request.op !== 'info') {
      const ask = sealRequest(key, from.id, { op: 'info' });
      to = new ReplyOpener(key, ask).finish(await server.handle(ask.envelope, never, () => {})).oneTimeKeys[0];
    }
    const sent = sealRequest(key, from.id, request, to);
    return { ...sent, opener: new ReplyOpener(key, sent) };
  };
  const call = async (request: BridgeRequest, options: { from?: From; signal?: AbortSignal; onEvent?: (event: BridgeEvent, requestId: string) => void } = {}) => {
    const { requestId, envelope, opener } = await seal(request, options.from);
    const events: BridgeEvent[] = [];
    const chunks = await server.handle(envelope, options.signal ?? never, (sealed) => {
      const event = opener.event(sealed)!;
      events.push(event);
      options.onEvent?.(event, requestId);
    });
    return { ...opener.finish(chunks), events, envelope };
  };
  return { store, server, device, seal, call };
}

type Chat = Extract<BridgeResult, { op: 'chat' }>;

// On Windows, the user's own folder is private already.
test('stored secrets are owner-only', { skip: process.platform === 'win32' }, () => {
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

test('invitations to other computers reach only their phone, until it is done or they expire', async () => {
  const { store, device, call } = setup();
  const other = { ...device, id: randomId(), key: toBase64Url(randomBytes(32)) };
  store.writeDevice(other);
  const until = Date.now() + 60_000;
  store.writeDevice({ ...device, invitations: [{ code: 'one', deviceId: '1', until }, { code: 'old', deviceId: '2', until: 1 }] });
  const invitations = async (from = device) => {
    const { result } = await call({ op: 'sessions' }, { from });
    assert.ok(result.ok && result.op === 'sessions');
    return result.invitations ?? [];
  };
  assert.deepEqual(await invitations(), ['one']);
  assert.deepEqual(await invitations(other), []);
  await call({ op: 'invitation-done', deviceId: '1' }, { from: other });
  assert.deepEqual(await invitations(), ['one']);
  await call({ op: 'invitation-done', deviceId: '1' });
  assert.deepEqual(await invitations(), []);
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

test('one-time keys: used once, kept from forgeries, replaced, and gone after a restart', async () => {
  const { store, server, device, seal, call } = setup();
  const chat = { op: 'chat', agentId: 'echo', text: 'hi' } as const;
  const sent = await seal(chat);
  const envelope = JSON.parse(sent.envelope);

  // Nobody can use up a key without knowing the device key.
  const forged = JSON.stringify({ ...envelope, requestId: randomId(), sealed: 'AAAA' });
  await assert.rejects(server.handle(forged, never, () => {}), /decrypted/);

  const reply = sent.opener.finish(await server.handle(sent.envelope, never, () => {}));
  assert.ok(reply.result.ok);
  assert.ok(reply.oneTimeKeys.length > 0 && !reply.oneTimeKeys.includes(envelope.to));

  // Used again for another message, the key is unknown and nothing runs.
  const send = async (to: string, target = server) => {
    const again = sealRequest(fromBase64Url(device.key), device.id, chat, to);
    return new ReplyOpener(fromBase64Url(device.key), again).finish(await target.handle(again.envelope, never, () => assert.fail('ran'))).result;
  };
  const refused = await send(envelope.to);
  assert.ok(!refused.ok && refused.isKeyUnknown);
  const restarted = new BridgeServer(new Store(store.dir));
  const afterRestart = await send(reply.oneTimeKeys[0]!, restarted);
  assert.ok(!afterRestart.ok && afterRestart.isKeyUnknown);
  // A repeat of a request that did run must not be told that it did not run.
  await assert.rejects(server.handle(sent.envelope, never, () => {}), /Duplicate/);
  await assert.rejects(restarted.handle(sent.envelope, never, () => {}), /Duplicate/);

  // Unused keys do not pile up: the oldest are dropped.
  const [oldest] = (await call({ op: 'info' })).oneTimeKeys;
  for (let i = 0; i < 7; i++) await call({ op: 'info' });
  const dropped = await send(oldest!);
  assert.ok(!dropped.ok && dropped.isKeyUnknown);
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

test('stopping kills the agent, and the next message in the queue runs', async () => {
  const { call } = setup();
  const pidFile = join(root, 'pid');
  const controller = new AbortController();
  const first = (await call({ op: 'chat', agentId: 'echo', text: 'hi' })).result as Chat;
  const { conversationId } = first;
  const running = call({ op: 'chat', agentId: 'echo', text: `hang ${pidFile}`, conversationId }, { signal: controller.signal });
  while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8')) await sleep(20);
  const second = call({ op: 'chat', agentId: 'echo', text: 'x', conversationId });
  await sleep(300);
  controller.abort();
  assert.deepEqual((await running).result, { ok: false, error: 'Stopped.' });
  assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), /ESRCH/);
  assert.equal(((await second).result as Chat).text, 'echo: x');
});

test('messages of a chat wait for each other, also before the first reply, and can be taken back', async () => {
  const { store, server, device, seal, call } = setup();
  const newConversationId = randomId();
  const pidFile = join(root, 'pid-queue');
  const done: string[] = [];
  const send = async (text: string, signal = never) => {
    const { envelope, requestId, opener } = await seal({ op: 'chat', agentId: 'echo', text, newConversationId });
    let isAccepted = false;
    const reply = server.handle(envelope, signal, () => {}, () => (isAccepted = true)).then((chunks) => {
      done.push(text);
      return opener.finish(chunks).result;
    });
    assert.ok(isAccepted, 'the order is settled once the phone hears that the message arrived');
    return { requestId, reply };
  };
  const [stop, takeBack] = [new AbortController(), new AbortController()];
  const first = await send(`hang ${pidFile}`, stop.signal);
  const second = await send('two', takeBack.signal);
  const third = await send('env');
  const fourth = await send('four');
  while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8')) await sleep(20);
  const { result } = await call({ op: 'progress', requestIds: [first, second, third].map(({ requestId }) => requestId) });
  assert.ok(result.ok && result.op === 'progress');
  assert.deepEqual(result.running.map(({ isQueued }) => isQueued), [undefined, true, true]);

  // Leaving the queue does not let the later ones pass the one that runs.
  takeBack.abort();
  assert.deepEqual(await second.reply, { ok: false, error: 'Stopped.' });
  await sleep(200);
  assert.deepEqual(done, ['two']);
  stop.abort();
  await first.reply;
  const env = JSON.parse(((await third.reply) as Chat).text);
  assert.equal(env.isNew, '0', 'it continues the conversation that the first message started');
  assert.equal(((await fourth.reply) as Chat).conversationId, newConversationId);
  assert.deepEqual(done.slice(2), ['env', 'four']);

  // A revoked phone does not run what it left in the queue.
  rmSync(pidFile);
  const again = new AbortController();
  const running = await send(`hang ${pidFile}`, again.signal);
  const late = await send('late');
  store.removeDevice(device.id);
  again.abort();
  await running.reply;
  assert.match(JSON.stringify(await late.reply), /not paired/);
});

async function runAdapter(agent: Partial<AgentConfig> & Pick<AgentConfig, 'type'>, text: string, session?: string) {
  const events: BridgeEvent[] = [];
  const sessions: string[] = [];
  const reply = await adapters[agent.type]({ id: 'x', name: 'X', cwd: root, command: fake, ...agent }, {
    text, session, signal: never,
    onEvent: (event) => events.push(event),
    onSession: (id) => sessions.push(id),
    askApproval: async () => assert.fail('unexpected permission request'),
  });
  const live = events.map((event) => (event.type === 'delta' ? event.text : '')).join('');
  const tools = events.flatMap((event) => (event.type === 'tool' ? [`${event.name}: ${event.detail}`] : []));
  return { reply, live, tools, session: sessions.at(-1) };
}

const viaNode = (kind: string) => ({ command: process.execPath, args: [fake, kind] });

test('claude', async () => {
  const agent = { type: 'claude', command: fakeClaude } as const;
  const first = await runAdapter(agent, 'hi');
  assert.equal(first.reply, 'Looking.\n\nhi via claude-session');
  assert.equal(first.live, first.reply);
  assert.equal(first.session, 'claude-session');
  assert.equal(first.tools[0], 'Bash: ls');
  assert.match(first.tools[1]!, /Write was blocked/);
  assert.match((await runAdapter(agent, 'hi', 'abc')).reply, /via abc$/);
  await assert.rejects(runAdapter({ ...agent, args: ['--fail'] }, 'hi'), /Credit balance/);
});

test('claude: auto mode, unless the agent is set up otherwise', async () => {
  const flags = async (more: Partial<AgentConfig>, session?: string) =>
    (await runAdapter({ type: 'claude', command: fakeClaude, ...more }, 'flags', session)).reply;
  assert.equal(await flags({}), '--permission-mode auto');
  assert.equal(await flags({}, 'abc'), '--permission-mode auto --resume abc');
  assert.equal(await flags({ args: ['--model', 'opus'] }), '--model opus --permission-mode auto');
  for (const args of [['--permission-mode', 'manual'], ['--permission-mode=plan'], ['--dangerously-skip-permissions']]) {
    assert.equal(await flags({ args }), args.join(' '));
  }
  assert.equal(await flags({ approvals: false }), 'none');
});

test('codex', async () => {
  const first = await runAdapter({ type: 'codex' }, 'hi');
  assert.equal(first.reply, 'One.\n\nhi via codex-session');
  assert.deepEqual(first.tools, ['shell: ls']);
  assert.match((await runAdapter({ type: 'codex', args: ['--sandbox', 'read-only'] }, 'hi', 'abc')).reply, /via abc$/);
  await assert.rejects(runAdapter({ type: 'codex' }, 'fail'), /model not found/);
});

test('codex: a copy of a session', async () => {
  const reply = await adapters.codex({ id: 'x', name: 'X', type: 'codex', cwd: root, command: fake }, {
    text: 'hi', session: 'abc', fork: true, signal: never, onEvent: () => {}, onSession: (id) => assert.equal(id, 'copy-of-abc'),
    askApproval: async () => false,
  });
  assert.match(reply, /via copy-of-abc$/);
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

test('approvals: the phone sees the full command and its answer decides', async () => {
  const { store, call } = setup([{ id: 'c', name: 'C', type: 'claude', cwd: root, command: fakeClaude }]);
  const other = { id: randomId(), name: 'Other', key: toBase64Url(randomBytes(32)) };
  store.writeDevice(other);
  for (const allow of [true, false]) {
    const { result, events } = await call({ op: 'chat', agentId: 'c', text: 'ask' }, {
      onEvent: async (event, requestId) => {
        if (event.type !== 'approval') return;
        assert.deepEqual({ ...event.approval, id: '' }, { id: '', tool: 'Bash', detail: 'rm -r build' });
        const answer = { op: 'approve', approvalId: event.approval.id, allow } as const;
        const ask = { op: 'progress' as const, requestIds: [requestId, 'other'] };
        const brief = { requestId, approvals: [event.approval] };
        assert.deepEqual((await call(ask)).result, { ok: true, op: 'progress', running: [brief] });
        const full = (await call({ ...ask, detail: requestId })).result;
        assert.deepEqual(full, { ok: true, op: 'progress', running: [{ ...brief, text: '', tools: [] }] });
        // Another paired phone can neither see nor answer it.
        assert.deepEqual((await call(ask, { from: other })).result, { ok: true, op: 'progress', running: [] });
        assert.equal((await call({ ...answer, allow: true }, { from: other })).result.ok, false);
        assert.ok((await call(answer)).result.ok);
        assert.match(((await call(answer)).result as { error: string }).error, /already answered/);
      },
    });
    const expected = allow ? { behavior: 'allow', updatedInput: { command: 'rm -r build' } } : { behavior: 'deny', message: 'The user denied this.' };
    assert.equal((result as Chat).text, `r1 ${JSON.stringify(expected)}`);
    assert.ok(events.some((event) => event.type === 'approval-done'));
    assert.deepEqual(events.filter((e) => e.type === 'tool').map((e) => e.name), allow ? [] : ['Bash was denied']);
  }
});

test('approvals: stopping, withdrawing, questions, and opting out', async () => {
  const claude = { id: 'c', name: 'C', type: 'claude', cwd: root, command: fakeClaude } as const;
  const { call } = setup([claude, { ...claude, id: 'strict', approvals: false }]);
  const controller = new AbortController();
  const stopped = await call({ op: 'chat', agentId: 'c', text: 'ask' }, {
    signal: controller.signal,
    onEvent: (event) => event.type === 'approval' && controller.abort(),
  });
  assert.deepEqual(stopped.result, { ok: false, error: 'Stopped.' });
  const withdrawn = await call({ op: 'chat', agentId: 'c', text: 'withdraw' });
  assert.equal((withdrawn.result as Chat).text, 'withdrawn');
  assert.ok(withdrawn.events.some((event) => event.type === 'approval-done'));
  assert.match(((await call({ op: 'chat', agentId: 'c', text: 'question' })).result as Chat).text, /plain text/);
  const strict = await call({ op: 'chat', agentId: 'strict', text: 'ask' });
  assert.match((strict.result as Chat).text, /does not allow/);
  assert.ok(!strict.events.some((event) => event.type === 'approval'));
});

test('approval details show edits, hidden characters, and cut text', () => {
  assert.equal(describeApproval('Edit', { file_path: 'a', old_string: 'x\ny', new_string: 'z' }), 'a\n\n- x\n- y\n+ z');
  assert.equal(describeApproval('Bash', { command: 'ls \u202e; rm' }), 'ls \\u202e; rm');
  assert.match(describeApproval('Bash', { command: 'x'.repeat(20_005) }), /^WARNING: too long to show. 5 characters/);
  assert.equal(describeApproval('mcp__x', { a: 1 }), '{\n  "a": 1\n}');
});

test('sessions from this computer: found, readable, and continued without disturbing open ones', async () => {
  const claudeHome = mkdtempSync(join(root, 'claude-'));
  const codexHome = mkdtempSync(join(root, 'codex-'));
  const folder = join(root, 'website');
  for (const dir of [folder, join(claudeHome, 'projects', 'p'), join(codexHome, 'sessions', '2026')]) mkdirSync(dir, { recursive: true });
  const [open, closed, empty, codex] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const lines = (records: unknown[]) => records.map((record) => JSON.stringify(record)).join('\n');
  const user = (content: unknown, more = {}) => ({ type: 'user', cwd: folder, message: { content }, ...more });
  const agent = (...content: unknown[]) => ({ type: 'assistant', cwd: folder, message: { content } });
  const transcript = [
    { type: 'mode' },
    user('Summary of earlier work', { isCompactSummary: true }),
    user('<task-notification>done</task-notification>'),
    user('Fix it<system-reminder>hidden</system-reminder>'),
    agent({ type: 'thinking', thinking: 'secret thought' }, { type: 'text', text: 'On it.' }),
    agent({ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }),
    user([{ type: 'tool_result', content: 'file' }]),
    { ...agent({ type: 'text', text: 'from a subagent' }), isSidechain: true },
    agent({ type: 'text', text: 'Fixed.' }),
    user([{ type: 'text', text: 'Thanks' }]),
    { type: 'ai-title', aiTitle: 'Fix the site' },
  ];
  const claudeFile = (id: string) => join(claudeHome, 'projects', 'p', `${id}.jsonl`);
  for (const id of [open, closed]) writeFileSync(claudeFile(id), `${lines(transcript)}\n{"cut off`);
  writeFileSync(claudeFile(empty), lines([{ type: 'mode' }]));
  writeFileSync(join(codexHome, 'sessions', '2026', `rollout-2026-01-01T00-00-00-${codex}.jsonl`), lines([
    { type: 'session_meta', payload: { cwd: folder } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello Codex' }] } },
    { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":"pwd"}' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi.' }] } },
  ]));
  const env = { CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome, FAKE_CLAUDE_RUNNING: JSON.stringify([{ sessionId: open, status: 'busy' }]) };
  Object.assign(process.env, env);
  try {
    const base = { name: 'X', cwd: root };
    const { store, call } = setup([
      { ...base, id: 'home', type: 'claude', command: fakeClaude },
      { ...base, id: 'site', type: 'claude', command: fakeClaude, cwd: folder },
      { ...base, id: 'codex', type: 'codex', command: fake },
      { ...base, id: 'echo', type: 'custom', command: fake },
    ]);
    const list = async () => {
      const { result } = await call({ op: 'sessions' });
      assert.ok(result.ok && result.op === 'sessions');
      return result.sessions.map(({ id, agentId, title, state }) => ({ id, agentId, title, state }));
    };
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    const isOpen = { id: open, agentId: 'site', title: 'Fix the site', state: 'working' };
    const first = await list();
    assert.deepEqual(first[0], isOpen);
    assert.deepEqual(first.toSorted(byId), [
      isOpen,
      { id: closed, agentId: 'site', title: 'Fix the site', state: 'closed' },
      { id: codex, agentId: 'codex', title: 'Hello Codex', state: 'closed' },
    ].toSorted(byId));

    const history = async (agentId: string, sessionId: string, known?: number) => {
      const { result } = await call({ op: 'history', agentId, sessionId, known });
      assert.ok(result.ok && result.op === 'history', JSON.stringify(result));
      return result;
    };
    // A session with the plugin takes messages itself. This stands in for the plugin.
    process.env.P2A_HOME = mkdtempSync(join(root, 'link-'));
    const inbox = join(process.env.P2A_HOME, 'sessions');
    const message = join(inbox, `${open}.json`);
    assert.equal((await history('site', open)).canType, false);
    mkdirSync(inbox);
    writeFileSync(join(inbox, `${open}.open`), '');
    assert.equal((await history('site', open)).canType, true);
    let received: any;
    const plugin = setInterval(() => {
      if (!existsSync(message)) return;
      received = JSON.parse(readFileSync(message, 'utf8'));
      rmSync(message);
    }, 20).unref();
    const type = async (text: string) => (await call({ op: 'type', agentId: 'site', sessionId: open, text })).result;
    assert.match(JSON.stringify(await type('too early')), /busy/);
    assert.deepEqual((await call({ op: 'interrupt', agentId: 'site', sessionId: open })).result, { ok: true, op: 'interrupt' });
    assert.equal(received.stop, true);
    const busy = process.env.FAKE_CLAUDE_RUNNING;
    process.env.FAKE_CLAUDE_RUNNING = JSON.stringify([{ sessionId: open, status: 'idle' }]);
    assert.deepEqual(await type('Hi\nthere'), { ok: true, op: 'type' });
    assert.equal(received.text, 'Hi\nthere');
    assert.ok(received.until > Date.now());

    // Queued: waits while the agent works, in order, and can be taken back.
    const queue = async (text: string) => (await call({ op: 'type', agentId: 'site', sessionId: open, text, queue: true })).result;
    const queued = async () => (await history('site', open)).queued;
    const become = (status: string) => (process.env.FAKE_CLAUDE_RUNNING = JSON.stringify([{ sessionId: open, status }]));
    const until = async (isTrue: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 100; i++) if (await isTrue()) return;
        else await sleep(100);
      assert.fail('took too long');
    };
    become('waiting');
    for (const text of ['one', 'two', 'three']) assert.deepEqual(await queue(text), { ok: true, op: 'type' });
    const before = (await queued())!;
    assert.deepEqual(before.map(({ text }) => text), ['one', 'two', 'three']);
    assert.ok((await call({ op: 'unqueue', sessionId: open, messageId: before[1]!.id })).result.ok);
    assert.equal(received.text, 'Hi\nthere', 'nothing is typed while it asks for permission');
    become('idle');
    await until(() => received.text === 'one');
    become('busy');
    await until(async () => (await queued())?.length === 1);
    await sleep(2500);
    assert.equal(received.text, 'one', 'the next one waits until the agent is done');
    become('idle');
    await until(() => received.text === 'three');
    become('busy');
    await until(async () => (await queued()) === undefined);
    clearInterval(plugin);

    // What could not be delivered stays visible, until the phone removes it.
    assert.ok((await queue('undelivered')).ok);
    rmSync(join(inbox, `${open}.open`));
    await until(async () => (await queued())?.[0]?.error !== undefined);
    const [failed] = (await queued())!;
    assert.match(failed!.error!, /no longer open/);
    assert.ok((await call({ op: 'unqueue', sessionId: open, messageId: failed!.id })).result.ok);
    assert.equal(await queued(), undefined);
    writeFileSync(join(inbox, `${open}.open`), '');
    become('idle');

    // Nobody takes it: it must not arrive later.
    const lost = await type('lost');
    assert.equal(lost.ok, false);
    assert.equal(existsSync(message), false);
    assert.equal((await history('site', open)).canType, false);
    process.env.FAKE_CLAUDE_RUNNING = busy;
    delete process.env.P2A_HOME;

    const shown = await history('site', open);
    assert.deepEqual(shown.messages, [
      { role: 'user', text: 'Fix it', tools: [] },
      { role: 'agent', text: 'On it.\n\nFixed.', tools: [{ name: 'Bash', detail: 'ls' }] },
      { role: 'user', text: 'Thanks', tools: [] },
    ]);
    assert.equal((await history('site', open, shown.updatedAt)).messages, undefined);
    assert.deepEqual((await history('codex', codex)).messages, [
      { role: 'user', text: 'Hello Codex', tools: [] },
      { role: 'agent', text: 'Hi.', tools: [{ name: 'shell', detail: 'pwd' }] },
    ]);

    const chat = async (agentId: string, more: { sessionId?: string; conversationId?: string }) =>
      (await call({ op: 'chat', agentId, text: 'where', ...more })).result as Chat;
    // Closed: goes on in the same session and folder, and is then a chat of this phone.
    const same = await chat('site', { sessionId: closed });
    assert.ok(same.text.endsWith(`via ${closed} in ${folder}`), same.text);
    assert.deepEqual((await list()).map(({ id }) => id).includes(closed), false);
    // Open: goes on in a copy, and stays in that copy.
    const copy = await chat('home', { sessionId: open });
    assert.ok(copy.text.endsWith(`via copy-of-${open} in ${folder}`), copy.text);
    assert.equal(store.readConversation(copy.conversationId)?.session, `copy-of-${open}`);
    assert.match((await chat('codex', { sessionId: codex })).text, new RegExp(`via ${codex}$`));
    // Opened on the computer after the phone continued it: a copy again.
    process.env.FAKE_CLAUDE_RUNNING = JSON.stringify([{ sessionId: closed, status: 'idle' }]);
    assert.match((await chat('site', { conversationId: same.conversationId })).text, new RegExp(`via copy-of-${closed} in`));

    // Only known sessions, no paths, and no made-up conversation after a failure.
    for (const [agentId, sessionId] of [['site', randomUUID()], ['site', `../p/${closed}`], ['codex', closed], ['echo', closed]] as const) {
      const failed = (await call({ op: 'chat', agentId, text: 'x', sessionId })).result;
      assert.ok(!failed.ok && /no longer exists/.test(failed.error) && !failed.conversationId);
      assert.equal((await call({ op: 'history', agentId, sessionId })).result.ok, false);
    }
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
  }
});
