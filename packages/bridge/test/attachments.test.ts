import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ATTACHMENT_PIECE, MAX_ATTACHMENT_BYTES, randomBytes, randomId } from '@phone-to-agent/protocol';
import { findSession, readHistory } from '../src/agents/sessions.ts';
import { Attachments, picturesIn, withoutPaths } from '../src/attachments.ts';
import { Store } from '../src/store.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2a-attachments-')));
after(() => rmSync(root, { recursive: true, force: true }));

const frame = [0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 9, 1, 1, 0x11, 0];
const picture = (size = 50_000) => Buffer.concat([Buffer.from(frame), Buffer.from(randomBytes(Math.min(size, 65_000)))]);
const pieces = (data: Buffer) => data.toString('base64').match(new RegExp(`.{1,${ATTACHMENT_PIECE}}`, 'g'))!;
const upload = (to: Attachments, deviceId: string, data: Buffer, id = randomId()) => {
  const parts = pieces(data).map((part, index, { length: total }) => ({ id, index, total, data: part }));
  for (const part of parts.reverse()) to.add(deviceId, part); // any order will do
  return id;
};

test('pictures arrive in pieces, belong to one phone, and go when it is removed', () => {
  const store = new Store(mkdtempSync(join(root, 'home-')));
  const attachments = new Attachments(store.dir);
  const [phone, other] = [randomId(), randomId()];
  const data = picture();
  const id = upload(attachments, phone, data);
  const text = attachments.compose(phone, 'What is this?', [id]);
  const [file] = picturesIn(text);
  assert.deepEqual(readFileSync(file!), data);
  if (process.platform !== 'win32') assert.equal(statSync(file!).mode & 0o777, 0o600);
  assert.equal(withoutPaths(text), 'What is this?\n\n[Picture]');
  assert.equal(withoutPaths(text.slice(0, -20).replaceAll('\n', ' ')), 'What is this?\n\n[Picture]');
  assert.match(attachments.compose(phone, '', [id]), /^Look at the attached picture/);
  assert.equal(attachments.compose(phone, 'plain'), 'plain');
  assert.throws(() => attachments.compose(other, 'x', [id]), /no longer has/);
  store.removeDevice(phone);
  assert.ok(!existsSync(file!));
});

test('refuses what is not a picture, too large, or names another file', () => {
  const attachments = new Attachments(mkdtempSync(join(root, 'home-')));
  const phone = randomId();
  const piece = { id: randomId(), index: 0, total: 1, data: Buffer.from('#!/bin/sh').toString('base64') };
  assert.throws(() => attachments.add(phone, piece), /not a picture/);
  assert.throws(() => attachments.add(phone, { ...piece, id: '../../../x' }), /Unexpected/);
  assert.throws(() => attachments.add(phone, { ...piece, index: 1 }), /Unexpected/);
  assert.throws(() => attachments.add(phone, { ...piece, total: 10_000 }), /Unexpected/);
  assert.throws(() => upload(attachments, phone, Buffer.concat([picture(), Buffer.alloc(MAX_ATTACHMENT_BYTES)])), /too large/);
  assert.throws(() => attachments.compose(phone, ' ', []), /empty/);
  assert.throws(() => attachments.compose(phone, 'x', ['../config']), /no longer has/);
  for (let i = 0; i < 8; i++) attachments.add(phone, { ...piece, id: randomId(), total: 2 });
  assert.throws(() => attachments.add(phone, { ...piece, id: randomId(), total: 2 }), /Too many/);
  assert.deepEqual(picturesIn('[Picture from the phone: /etc/passwd]'), []);
});

test('sessions that begin with large pictures are still found', async () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  try {
    const id = randomUUID();
    mkdirSync(join(root, 'claude', 'projects', 'p'), { recursive: true });
    const content = [{ type: 'text', text: 'Look' }, { type: 'image', source: { data: 'x'.repeat(1_100_000) } }];
    const records = [{ type: 'queue-operation' }, { type: 'user', cwd: root, message: { content } }, { type: 'assistant', message: { content: [{ type: 'text', text: 'Yes' }] } }];
    writeFileSync(join(root, 'claude', 'projects', 'p', `${id}.jsonl`), records.map((record) => JSON.stringify(record)).join('\n'));
    const agent = { id: 'claude', name: 'Claude', type: 'claude', cwd: root, command: join(root, 'missing') } as const;
    const session = await findSession(agent, id);
    assert.deepEqual([session.cwd, session.title], [root, 'Look']);
    assert.deepEqual(readHistory(agent, session).map((item) => item.text), ['Look', 'Yes']);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});
