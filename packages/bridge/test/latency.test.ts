import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SealedEvent } from '@phone-to-agent/protocol';
import { listSessions } from '../src/agents/sessions.ts';
import { acknowledge, openStream } from '../src/blocks.ts';

const event = (seq: number): SealedEvent => ({ seq, publicKey: 'key', sealed: 'x' });

test('live events from before the stream is open arrive first, and in order', async () => {
  const sent: number[] = [];
  let isEnded = false;
  let open = (_: Parameters<typeof openStream>[0] extends () => Promise<infer T> ? T : never) => {};
  const stream = openStream(() => new Promise((resolve) => (open = resolve)));
  stream.write(event(0));
  stream.write(event(1));
  const ended = stream.end();
  assert.deepEqual([sent, isEnded], [[], false]);
  open({ write: ({ seq }) => void sent.push(seq), end: async () => void (isEnded = true) });
  await ended;
  assert.deepEqual([sent, isEnded], [[0, 1], true]);
  stream.write(event(2));
  assert.deepEqual(sent, [0, 1, 2]);
});

test('a live stream that fails does not fail the request', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const refused = openStream(async () => {
    throw new Error('refused');
  });
  refused.write(event(0));
  await refused.end();
  refused.write(event(1));
  assert.equal(warn.mock.callCount(), 1);

  const broken = openStream(async () => ({
    write: () => {
      throw new Error('ended');
    },
    end: async () => {},
  }));
  broken.write(event(0));
  await broken.end();
  broken.write(event(1));
  assert.equal(warn.mock.callCount(), 2);
});

test('the phone hears several times that its request has arrived, until the request ends', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let count = 0;
  const stop = acknowledge(() => count++);
  assert.equal(count, 1);
  t.mock.timers.tick(10_000);
  assert.equal(count, 3);
  stop();
  t.mock.timers.tick(60_000);
  assert.equal(count, 3);
});

test('sessions are described again once something about them changed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'p2a-codex-'));
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    const id = randomUUID();
    mkdirSync(join(home, 'sessions'));
    const file = join(home, 'sessions', `rollout-${id}.jsonl`);
    const line = (value: unknown) => `${JSON.stringify(value)}\n`;
    writeFileSync(file, line({ type: 'session_meta', payload: { cwd: home } }));
    const titles = async () => (await listSessions([{ id: 'x', name: 'X', type: 'codex', cwd: home }], new Set())).map(({ title }) => title);
    assert.deepEqual(await titles(), []);
    appendFileSync(file, line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] } }));
    assert.deepEqual(await titles(), ['Hello']);
    // The name of a session is in a file that all of them share.
    writeFileSync(join(home, 'session_index.jsonl'), line({ id, thread_name: 'Named' }));
    assert.deepEqual(await titles(), ['Named']);
    appendFileSync(join(home, 'session_index.jsonl'), line({ id, thread_name: 'Renamed' }));
    assert.deepEqual(await titles(), ['Renamed']);
  } finally {
    if (before === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before;
    rmSync(home, { recursive: true, force: true });
  }
});
