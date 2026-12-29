import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodePairingCode,
  deriveDeviceKey,
  encodePairingCode,
  EventOpener,
  EventSealer,
  fromBase64Url,
  generateKeyPair,
  openLocal,
  openRequest,
  openResult,
  parseEnvelope,
  randomBytes,
  randomId,
  sealLocal,
  sealRequest,
  sealResult,
  toBase64Url,
} from '../src/index.ts';

const key = randomBytes(32);

test('base64url matches Node for every length', () => {
  for (let length = 0; length < 70; length++) {
    const bytes = randomBytes(length);
    assert.equal(toBase64Url(bytes), Buffer.from(bytes).toString('base64url'));
    assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes);
  }
});

test('pairing code round-trips and rejects junk', () => {
  const code = { agentName: 'a', apiKey: 'bk_x', deviceId: randomId(), secret: randomBytes(32), computerName: 'Mäc 💻' };
  assert.deepEqual(decodePairingCode(` ${encodePairingCode(code)}\n`), code);
  assert.throws(() => decodePairingCode('https://example.com'), /not a Phone to Agent/);
  assert.throws(() => decodePairingCode(encodePairingCode(code).slice(0, -8)), /damaged/);
});

test('both sides derive the same device key, bound to the QR secret', () => {
  const phone = generateKeyPair();
  const bridge = generateKeyPair();
  const secret = randomBytes(32);
  const a = deriveDeviceKey(phone.secretKey, bridge.publicKey, secret);
  assert.deepEqual(a, deriveDeviceKey(bridge.secretKey, phone.publicKey, secret));
  assert.notDeepEqual(a, deriveDeviceKey(bridge.secretKey, phone.publicKey, randomBytes(32)));
});

test('requests: round-trip, hidden plaintext, tamper, wrong key, expiry', () => {
  const deviceId = randomId();
  const request = { op: 'chat', agentId: 'claude', text: 'super-secret-text' } as const;
  const { envelope } = sealRequest(key, deviceId, request);
  assert.ok(!envelope.includes('super-secret') && !envelope.includes('claude'));
  const parsed = parseEnvelope(envelope);
  assert.deepEqual(openRequest(key, parsed), request);
  assert.throws(() => openRequest(randomBytes(32), parsed), /decrypted/);
  assert.throws(() => openRequest(key, { ...parsed, deviceId: randomId() }), /decrypted/);
  assert.throws(() => openRequest(key, { ...parsed, requestId: randomId() }), /decrypted/);
  assert.throws(() => openRequest(key, parsed, Date.now() + 11 * 60_000), /expired/);
  assert.throws(() => parseEnvelope(envelope.replace(deviceId, '../../etc/passwd')), /Not a Phone/);
  assert.throws(() => parseEnvelope('null'), /Not a Phone/);
});

test('events: ordered, duplicates dropped, forged sequence rejected', () => {
  const requestId = randomId();
  const sealer = new EventSealer(key, requestId);
  const opener = new EventOpener(key, requestId);
  const first = sealer.seal({ type: 'delta', text: 'a' });
  const second = sealer.seal({ type: 'delta', text: 'b' });
  assert.deepEqual(opener.open(first), { type: 'delta', text: 'a' });
  assert.equal(opener.open(first), null);
  assert.throws(() => opener.open({ ...second, seq: 7 }), /decrypted/);
  assert.deepEqual(opener.open(second), { type: 'delta', text: 'b' });
});

test('results: chunked across multibyte text, any order, truncation detected', () => {
  const requestId = randomId();
  const result = { ok: true, op: 'chat', text: 'é💡'.repeat(9000), conversationId: 'c' } as const;
  const chunks = sealResult(key, requestId, result);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every((chunk) => chunk.length < 16_384));
  assert.deepEqual(openResult(key, requestId, chunks.toReversed()), result);
  assert.throws(() => openResult(key, requestId, chunks.slice(0, -1)), /incomplete/);
  assert.throws(() => openResult(key, requestId, []), /incomplete/);
  const relabelled = chunks.slice(0, 1).map((c) => JSON.stringify({ ...JSON.parse(c), total: 1 }));
  assert.throws(() => openResult(key, requestId, relabelled), /decrypted/);
});

test('local storage encryption is bound to the entry name', () => {
  const stored = sealLocal(key, 'chat-1', 'hello');
  assert.equal(openLocal(key, 'chat-1', stored), 'hello');
  assert.throws(() => openLocal(key, 'chat-2', stored), /decrypted/);
});
