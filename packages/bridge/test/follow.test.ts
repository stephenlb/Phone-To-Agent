/** Following a session: the app's client and the bridge, with a stand-in for Blocks between them. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, DetachedError, OfflineError } from '@phone-to-agent/client';
import { HOLD_MS, randomBytes, randomId, RECEIVED, toBase64Url } from '@phone-to-agent/protocol';
import { BridgeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'p2a-follow-')));
after(() => rmSync(home, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = join(home, 'claude');
process.env.P2A_HOME = home;
const line = (text: string) => `${JSON.stringify({ type: 'user', cwd: home, message: { content: text } })}\n`;

function setup() {
  const session = randomUUID();
  const file = join(home, 'claude', 'projects', 'p', `${session}.jsonl`);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, line('one'));
  const become = (status?: string) => (process.env.FAKE_CLAUDE_RUNNING = JSON.stringify(status ? [{ sessionId: session, status }] : []));
  become();
  const store = new Store(mkdtempSync(join(home, 'home-')));
  const command = join(import.meta.dirname, 'fake-claude.js');
  store.writeConfig({ agentName: 'a', apiKey: 'k', computerName: 'Mac', agents: [{ id: 'c', name: 'C', type: 'claude', cwd: home, command }] });
  const device = { id: randomId(), name: 'Phone', key: toBase64Url(randomBytes(32)) };
  store.writeDevice(device);
  const server = new BridgeServer(store);
  const phone = new Connection({ agentName: 'a', apiKey: 'k', deviceId: device.id, key: device.key });
  const tasks = new Map<string, AbortController>();
  const blocks = {
    isAsleep: false,
    cancelTask: async (taskId: string) => tasks.get(taskId)?.abort(),
    sendMessage: async ({ requestParts }: { requestParts: { text: string }[] }) => {
      const taskId = randomId();
      const controller = new AbortController();
      tasks.set(taskId, controller);
      let acknowledge = (_: { message: string }) => {};
      let chunks: string[] = [];
      const done = new Promise((resolve) => setImmediate(resolve)).then(async () => {
        if (blocks.isAsleep) {
          acknowledge({ message: RECEIVED });
          return new Promise(() => {});
        }
        chunks = await server.handle(requestParts[0]!.text, controller.signal, () => {}, () => acknowledge({ message: RECEIVED }));
        return { state: 'completed' };
      });
      return {
        taskId,
        onProgress: (listener: typeof acknowledge) => (acknowledge = listener),
        waitForTerminal: () => done,
        listArtifacts: () => chunks,
        downloadArtifact: async (chunk: string) => ({ data: new TextEncoder().encode(chunk) }),
        cancel: async () => controller.abort(),
        close: () => {},
      };
    },
  };
  (phone as unknown as { client: unknown }).client = Promise.resolve(blocks);
  const holding = () => (server as unknown as { holding: number }).holding;
  const isHeld = async () => {
    for (let i = 0; i < 200 && holding() === 0; i++) await sleep(10);
    assert.ok(holding() > 0);
  };
  return { session, file, become, store, device, server, phone, blocks, holding, isHeld };
}

test('news from a session arrives once there is some', async () => {
  const { session, file, become, phone, isHeld, holding, server, device } = setup();
  const first = await phone.history('c', session);
  assert.deepEqual([first.messages?.length, first.state], [1, 'closed']);

  let isAnswered = false;
  const news = phone.history('c', session, first.updatedAt, first.version).finally(() => (isAnswered = true));
  await isHeld();
  await sleep(600);
  assert.equal(isAnswered, false);
  const writtenAt = Date.now();
  appendFileSync(file, line('two'));
  const second = await news;
  assert.ok(Date.now() - writtenAt < 5000);
  assert.deepEqual(second.messages?.map(({ text }) => text), ['one', 'two']);

  // What the phone has not seen yet is not held back.
  assert.equal((await phone.history('c', session, second.updatedAt, first.version)).version, second.version);

  // The state does not show in the file.
  const state = phone.history('c', session, second.updatedAt, second.version);
  await isHeld();
  become('waiting');
  const third = await state;
  assert.deepEqual([third.state, third.messages], ['waiting', undefined]);

  // Neither does the queue.
  const queue = phone.history('c', session, third.updatedAt, third.version);
  await isHeld();
  (server as unknown as { typing: { add(...args: string[]): void } }).typing.add(device.id, 'c', session, 'later');
  assert.equal((await queue).queued?.[0]?.text, 'later');
  assert.equal(holding(), 0);
});

test('waiting for news ends when the phone leaves, and when it is revoked', async () => {
  const { session, phone, isHeld, holding, store, device } = setup();
  const { version, updatedAt } = await phone.history('c', session);
  const leave = new AbortController();
  const left = phone.history('c', session, updatedAt, version, leave.signal);
  await isHeld();
  leave.abort();
  await assert.rejects(left, DetachedError);
  for (let i = 0; i < 100 && holding() > 0; i++) await sleep(10);
  assert.equal(holding(), 0);

  const revoked = phone.history('c', session, updatedAt, version);
  await isHeld();
  store.removeDevice(device.id);
  await assert.rejects(revoked, /not paired/);
});

test('only some requests wait at a time', async () => {
  const { session, phone, server } = setup();
  const { version, updatedAt } = await phone.history('c', session);
  (server as unknown as { holding: number }).holding = 8;
  const askedAt = Date.now();
  assert.equal((await phone.history('c', session, updatedAt, version)).version, version);
  assert.ok(Date.now() - askedAt < 5000);
});

test('a computer that falls asleep while it waits for news counts as offline', async (t) => {
  const { session, phone, blocks } = setup();
  const { version, updatedAt } = await phone.history('c', session);
  blocks.isAsleep = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lost = phone.history('c', session, updatedAt, version);
  const rejected = assert.rejects(lost, OfflineError);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(HOLD_MS + 15_000);
  await rejected;
});
