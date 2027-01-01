/**
 * End-to-end check over the real Blocks network, using the app's own client.
 * Needs BLOCKS_API_KEY and P2A_LIVE_AGENT (the name of a registered bridge agent).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, DetachedError, pairWithCode, type PendingRequest, StoppedError } from '@phone-to-agent/client';
import { encodePairingCode, MAX_ATTACHMENT_BYTES, randomBytes, randomId, toBase64Url } from '@phone-to-agent/protocol';
import type { AgentConfig } from '../src/agents/index.ts';
import { connect } from '../src/blocks.ts';
import { BridgeServer } from '../src/server.ts';
import { MAX_IMAGE_BYTES } from '../src/screenshot.ts';
import { Store } from '../src/store.ts';

const { BLOCKS_API_KEY: apiKey, P2A_LIVE_AGENT: agentName } = process.env;
if (!apiKey || !agentName) throw new Error('Set BLOCKS_API_KEY and P2A_LIVE_AGENT.');

const home = mkdtempSync(join(tmpdir(), 'p2a-live-'));
const startedAt = Date.now();
const step = (name: string) => console.log(`${((Date.now() - startedAt) / 1000).toFixed(1)}s  ${name}`);

const store = new Store(home);
const node = (id: string, script: string): AgentConfig =>
  ({ id, name: id, type: 'custom', cwd: home, command: process.execPath, args: ['-e', script] });
store.writeConfig({
  agentName,
  apiKey,
  computerName: 'Live test',
  agents: [
    node('slow', `let i = 0; const t = setInterval(() => { process.stdout.write('w' + i + ' '); if (++i === 6) clearInterval(t); }, 300)`),
    node('big', `process.stdout.write('é💡x'.repeat(9000))`),
    node('repeat', `process.stdin.pipe(process.stdout)`),
    node('hang', `setInterval(() => {}, 1000)`),
    { id: 'claude', name: 'claude', type: 'claude', cwd: home, command: join(import.meta.dirname, 'fake-claude.js') },
  ],
});
// As large as a picture of the screen may be.
const image = Buffer.from(Array.from({ length: 5 }, () => randomBytes(MAX_IMAGE_BYTES / 5)).flatMap((part) => [...part])).toString('base64');
let server = new BridgeServer(store, undefined, async (display) => ({ image, width: 4, height: 3, display, displays: 2 }));
const disconnect = await connect(store.readConfig(), { handle: (...request: Parameters<BridgeServer['handle']>) => server.handle(...request) } as BridgeServer);
step('bridge online');

const deviceId = randomId();
const secret = randomBytes(32);
store.writeDevice({ id: deviceId, name: 'Pending', key: toBase64Url(secret), pendingUntil: Date.now() + 60_000 });
const paired = await pairWithCode(encodePairingCode({ agentName, apiKey, deviceId, secret, computerName: 'x' }), 'Test phone');
assert.deepEqual([paired.name, paired.agents.length], ['Live test', 5]);
step('paired');

const phone = new Connection(paired.credentials);
const session = randomUUID();
process.env.CLAUDE_CONFIG_DIR = join(home, 'claude');
process.env.FAKE_CLAUDE_RUNNING = '[]';
const transcript = join(home, 'claude', 'projects', 'p', `${session}.jsonl`);
const line = (text: string) => `${JSON.stringify({ type: 'user', cwd: home, message: { content: text } })}\n`;
mkdirSync(join(transcript, '..'), { recursive: true });
writeFileSync(transcript, line('one'));
await Promise.all([
  (async () => {
    const deltas: string[] = [];
    const result = await phone.chat({ agentId: 'slow', text: 'hi', onEvent: (e) => e.type === 'delta' && deltas.push(e.text) });
    assert.ok(result.ok && result.text === 'w0 w1 w2 w3 w4 w5 ', JSON.stringify(result));
    assert.ok(deltas.length > 1, 'text should arrive live, in pieces');
    assert.equal(deltas.join(''), result.text);
    step(`streamed chat, ${deltas.length} pieces`);
  })(),
  (async () => {
    const result = await phone.chat({ agentId: 'big', text: 'hi' });
    assert.ok(result.ok && result.text === 'é💡x'.repeat(9000));
    step('63 KB reply');
  })(),
  (async () => {
    const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 9, 1, 1, 0x11, 0]), Buffer.from(image, 'base64')]);
    const began = Date.now();
    const id = await phone.attach(picture.subarray(0, MAX_ATTACHMENT_BYTES).toString('base64'));
    step(`sent a picture of ${MAX_ATTACHMENT_BYTES / 1024} KB in ${((Date.now() - began) / 1000).toFixed(1)}s`);
    const result = await phone.chat({ agentId: 'repeat', text: 'see', attachments: [id] });
    assert.ok(result.ok && /^see\n\n\[Picture from the phone: .+\.jpg\]$/.test(result.text), JSON.stringify(result));
  })(),
  (async () => {
    const result = await phone.screenshot(1);
    assert.ok(result.image === image && result.display === 1);
    step(`screenshot, ${Math.round(image.length / 1024)} KB`);
  })(),
  (async () => {
    const { version, updatedAt } = await phone.history('claude', session);
    assert.ok(version);
    const news = phone.history('claude', session, updatedAt, version);
    await sleep(5000);
    const writtenAt = Date.now();
    appendFileSync(transcript, line('two'));
    assert.equal((await news).messages?.length, 2);
    step(`news from a session after ${Date.now() - writtenAt} ms`);
  })(),
  (async () => {
    const controller = new AbortController();
    const running = phone.chat({ agentId: 'hang', text: 'hi', signal: controller.signal, onEvent: () => {} });
    setTimeout(() => controller.abort(), 4000);
    await assert.rejects(running, StoppedError);
    step('stopped a running agent');
  })(),
  (async () => {
    // Leaving a chat: the connection closes, progress is still visible, and it can be stopped.
    const detach = new AbortController();
    let pending = { taskId: '', requestId: '', secretKey: '' };
    const left = phone.chat({ agentId: 'slow', text: 'hi', detach: detach.signal, onEvent: () => detach.abort(), onSent: (p) => (pending = p) });
    await assert.rejects(left, DetachedError);
    const [progress] = await phone.progress([pending.requestId], pending.requestId);
    assert.match(progress?.text ?? '', /^w0/);
    const result = await phone.resume(pending);
    assert.ok(result.ok && result.text.startsWith('w0'));

    const leave = new AbortController();
    leave.abort();
    const hanging = phone.chat({ agentId: 'hang', text: 'hi', detach: leave.signal, onEvent: () => {}, onSent: (p) => (pending = p) });
    await assert.rejects(hanging, DetachedError);
    await phone.cancel(pending);
    const stopped = await phone.resume(pending).catch((error) => error);
    assert.ok(stopped instanceof StoppedError || stopped.error === 'Stopped.', String(stopped));
    step('left chats, checked on them, and stopped one');
  })(),
  (async () => {
    // The app is killed right after sending, and opened again once the agent is done.
    const doomed = new Connection(paired.credentials);
    const pending = await new Promise<PendingRequest>((resolve) => {
      doomed.chat({ agentId: 'slow', text: 'hi', onSent: resolve }).catch(() => {});
    });
    doomed.close();
    await sleep(6000);
    const reopened = new Connection(paired.credentials);
    const result = await reopened.resume(pending);
    assert.ok(result.ok && result.text.startsWith('w0'), JSON.stringify(result));
    reopened.close();
    step('picked up a finished reply after a restart');
  })(),
]);

// The computer restarts and loses its one-time keys. The phone notices and sends the message again.
server = new BridgeServer(new Store(home));
let sent = 0;
const recovered = await phone.chat({ agentId: 'slow', text: 'hi', onSent: () => sent++ });
assert.ok(recovered.ok && recovered.text === 'w0 w1 w2 w3 w4 w5 ');
assert.equal(sent, 2);
step('recovered from a restart');

await phone.unpair();
await assert.rejects(phone.info(), /not paired|could not/i);
step('unpaired');

phone.close();
disconnect();
rmSync(home, { recursive: true, force: true });
console.log('live test passed');
process.exit(0);
