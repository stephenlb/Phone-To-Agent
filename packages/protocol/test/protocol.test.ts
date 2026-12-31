import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodePairingCode,
  deriveDeviceKey,
  encodePairingCode,
  fromBase64Url,
  generateKeyPair,
  openLocal,
  openRequest,
  parseEnvelope,
  randomBytes,
  randomId,
  ReplyOpener,
  ReplySealer,
  sealLocal,
  sealRequest,
  toBase64Url,
  WEB_APP,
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
  assert.deepEqual(decodePairingCode(`${WEB_APP}#${encodePairingCode(code)}`), code);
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
  const oneTime = generateKeyPair();
  const { envelope } = sealRequest(key, deviceId, request, toBase64Url(oneTime.publicKey));
  assert.ok(!envelope.includes('super-secret') && !envelope.includes('claude'));
  const parsed = parseEnvelope(envelope);
  const secret = oneTime.secretKey;
  assert.deepEqual(openRequest(key, parsed, secret), request);
  // Both keys are needed: the device key proves the sender, the one-time key keeps it secret.
  assert.throws(() => openRequest(randomBytes(32), parsed, secret), /decrypted/);
  assert.throws(() => openRequest(key, parsed, randomBytes(32)), /decrypted/);
  assert.throws(() => openRequest(key, parsed), /decrypted/);
  assert.throws(() => openRequest(key, { ...parsed, to: undefined }), /decrypted/);
  for (const field of ['deviceId', 'requestId'] as const) {
    assert.throws(() => openRequest(key, { ...parsed, [field]: randomId() }, secret), /decrypted/);
  }
  for (const publicKey of [toBase64Url(generateKeyPair().publicKey), toBase64Url(new Uint8Array(32))]) {
    assert.throws(() => openRequest(key, { ...parsed, publicKey }, secret), /decrypted/);
  }
  assert.throws(() => openRequest(key, parsed, secret, Date.now() + 11 * 60_000), /expired/);
  assert.throws(() => parseEnvelope(envelope.replace(deviceId, '../../etc/passwd')), /Not a Phone/);
  assert.throws(() => parseEnvelope('null'), /Not a Phone/);
  assert.throws(() => parseEnvelope('{"v":1}'), /update the app/);
});

test('only requests without private content may go without a one-time key', () => {
  const open = (request: Parameters<typeof sealRequest>[2]) => openRequest(key, parseEnvelope(sealRequest(key, randomId(), request).envelope));
  assert.deepEqual(open({ op: 'info' }), { op: 'info' });
  assert.throws(() => open({ op: 'chat', agentId: 'a', text: 'x' }), /Unexpected/);
  assert.throws(() => open({ op: 'approve', approvalId: 'a', allow: true }), /Unexpected/);
});

function exchange() {
  const sent = sealRequest(key, randomId(), { op: 'info' });
  return { sent, sealer: new ReplySealer(key, parseEnvelope(sent.envelope)), opener: new ReplyOpener(key, sent) };
}

test('events: ordered, duplicates dropped, forged sequence and key rejected', () => {
  const { sealer, opener } = exchange();
  const first = sealer.event({ type: 'delta', text: 'a' });
  const second = sealer.event({ type: 'delta', text: 'b' });
  assert.deepEqual(opener.event(first), { type: 'delta', text: 'a' });
  assert.equal(opener.event(first), null);
  assert.throws(() => opener.event({ ...second, seq: 7 }), /decrypted/);
  assert.throws(() => opener.event({ ...second, publicKey: toBase64Url(generateKeyPair().publicKey) }), /decrypted/);
  assert.deepEqual(opener.event(second), { type: 'delta', text: 'b' });
});

test('results: chunked across multibyte text, any order, truncation detected', () => {
  const { sealer, opener } = exchange();
  const result = { ok: true, op: 'chat', text: 'é💡'.repeat(9000), conversationId: 'c' } as const;
  const reply = { result, oneTimeKeys: ['k'] };
  const chunks = sealer.finish(reply);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every((chunk) => chunk.length < 16_384));
  assert.deepEqual(opener.finish(chunks.toReversed()), reply);
  assert.throws(() => opener.finish(chunks.slice(0, -1)), /incomplete/);
  assert.throws(() => opener.finish([]), /incomplete/);
  const relabelled = chunks.slice(0, 1).map((c) => JSON.stringify({ ...JSON.parse(c), total: 1 }));
  assert.throws(() => opener.finish(relabelled), /decrypted/);
});

test('every message has new public keys, and the device key alone opens no reply', () => {
  const [a, b] = [exchange(), exchange()];
  const reply = { result: { ok: true, op: 'approve' } as const, oneTimeKeys: [] };
  const publicKeys = [a, b].flatMap(({ sent, sealer }) => [
    JSON.parse(sent.envelope).publicKey,
    JSON.parse(sealer.finish(reply)[0]!).publicKey,
  ]);
  assert.equal(new Set(publicKeys).size, 4);
  // Someone with the device key, and even the secret of another message, records this reply.
  const thief = new ReplyOpener(key, { requestId: a.sent.requestId, secretKey: b.sent.secretKey });
  assert.throws(() => thief.finish(a.sealer.finish(reply)), /decrypted/);
});

test('local storage encryption is bound to the entry name', () => {
  const stored = sealLocal(key, 'chat-1', 'hello');
  assert.equal(openLocal(key, 'chat-1', stored), 'hello');
  assert.throws(() => openLocal(key, 'chat-2', stored), /decrypted/);
});

test('data stored by earlier versions still opens', () => {
  const stored = 'tRAjmY2WIQiQDDnEbE_4tw.Tsvpd4Qwu4sQwp5aba-W2EJiPqM8UCzkRv-Tmw';
  assert.equal(openLocal(new Uint8Array(32).fill(7), 'chat-1', stored), 'saved before');
});
