/**
 * End-to-end check over the real Blocks network, using the app's own client.
 * Needs BLOCKS_API_KEY and P2A_LIVE_AGENT (the name of a registered bridge agent).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, DetachedError, pairWithCode, type PendingRequest, StoppedError } from '@phone-to-agent/client';
import { encodePairingCode, randomBytes, randomId, toBase64Url } from '@phone-to-agent/protocol';
import type { AgentConfig } from '../src/agents/index.ts';
import { connect } from '../src/blocks.ts';
import { BridgeServer } from '../src/server.ts';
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
    node('hang', `setInterval(() => {}, 1000)`),
  ],
});
let server = new BridgeServer(store);
const disconnect = await connect(store.readConfig(), { handle: (...request: Parameters<BridgeServer['handle']>) => server.handle(...request) } as BridgeServer);
step('bridge online');

const deviceId = randomId();
const secret = randomBytes(32);
store.writeDevice({ id: deviceId, name: 'Pending', key: toBase64Url(secret), pendingUntil: Date.now() + 60_000 });
const paired = await pairWithCode(encodePairingCode({ agentName, apiKey, deviceId, secret, computerName: 'x' }), 'Test phone');
assert.deepEqual([paired.name, paired.agents.length], ['Live test', 3]);
step('paired');

const phone = new Connection(paired.credentials);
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
