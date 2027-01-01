import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { type BridgeRequest, fromBase64Url, randomBytes, randomId, ReplyOpener, sealRequest, toBase64Url } from '@phone-to-agent/protocol';
import { jpegSize } from '../src/jpeg.ts';
import { BridgeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const root = mkdtempSync(join(tmpdir(), 'p2a-screenshot-'));
after(() => rmSync(root, { recursive: true, force: true }));
const never = new AbortController().signal;

test('a paired phone gets a picture of the display it asks for, encrypted', async () => {
  const store = new Store(root);
  store.writeConfig({ agentName: 'a', apiKey: 'bk_test', computerName: 'Mac', agents: [] });
  const device = { id: randomId(), name: 'Phone', key: toBase64Url(randomBytes(32)), pairedAt: 'now' };
  store.writeDevice(device);
  const image = Buffer.from(randomBytes(50_000)).toString('base64');
  const asked: number[] = [];
  const server = new BridgeServer(store, undefined, async (display) => {
    asked.push(display);
    return { image, width: 1600, height: 1000, display, displays: 2 };
  });
  const key = fromBase64Url(device.key);
  const send = async (request: BridgeRequest, to?: string) => {
    const sent = sealRequest(key, device.id, request, to);
    const chunks = await server.handle(sent.envelope, never, () => {});
    return { chunks, ...new ReplyOpener(key, sent).finish(chunks) };
  };
  const { oneTimeKeys } = await send({ op: 'info' });
  const { chunks, result } = await send({ op: 'screenshot', display: 1 }, oneTimeKeys[0]);
  assert.deepEqual(result, { ok: true, op: 'screenshot', image, width: 1600, height: 1000, display: 1, displays: 2 });
  assert.ok(chunks.length > 1 && !chunks.join('').includes(image.slice(0, 40)));
  await send({ op: 'screenshot' }, oneTimeKeys[1]);
  for (const [index, display] of [-1, 0.5, '1; rm' as unknown as number].entries()) {
    assert.equal((await send({ op: 'screenshot', display }, oneTimeKeys[2 + index])).result.ok, false);
  }
  assert.deepEqual(asked, [1, 0]);
});

test('reads the size of a JPEG, past the segments before it', () => {
  const header = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9];
  const frame = [0xff, 0xc0, 0, 11, 8, 0x03, 0xe8, 0x06, 0x40, 1, 1, 0x11, 0];
  assert.deepEqual(jpegSize(Buffer.from([...header, ...frame])), { width: 1600, height: 1000 });
  assert.throws(() => jpegSize(Buffer.from('not a picture')));
});
