/** Makes sure only one bridge runs per computer, using a local socket as the lock. */
import { chmodSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { isWindows, pipeName } from './windows.ts';

export type Status = 'starting' | 'online';

const socketPath = (dir: string) => (isWindows ? pipeName(dir, 'bridge') : join(dir, 'bridge.sock'));

/** Undefined if no bridge is running. */
export function readStatus(dir: string): Promise<Status | undefined> {
  return new Promise((resolve) => {
    const socket = connect(socketPath(dir));
    let text = '';
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('data', (data) => (text += data));
    socket.on('error', () => {});
    socket.on('close', () => resolve(text ? (text as Status) : undefined));
  });
}

export interface Instance {
  setStatus: (status: Status) => void;
  release: () => void;
}

/** Resolves with undefined if a bridge is already running. */
export async function claimInstance(dir: string): Promise<Instance | undefined> {
  if (await readStatus(dir)) return undefined;
  if (!isWindows) rmSync(socketPath(dir), { force: true }); // left over from a crash
  let status: Status = 'starting';
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.end(status);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socketPath(dir), resolve));
  if (!isWindows) chmodSync(socketPath(dir), 0o600);
  server.unref();
  return { setStatus: (next) => (status = next), release: () => server.close() };
}
