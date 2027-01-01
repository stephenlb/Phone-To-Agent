/**
 * Builds and runs "Phone to Agent Screen", the small app that takes pictures of the screen on a Mac. macOS gives
 * permissions to programs, and Node.js runs the scripts of everybody. See ../mac/ScreenHelper.swift.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { LABEL } from './background.ts';

const NAME = 'Phone to Agent Screen';
const TIMEOUT_MS = 25_000;
const BUILD_TIMEOUT_MS = 120_000;
const MAX_REPLY = 1024 * 1024;

export type HelperReply = { image: string; display: number; displays: number } | { allowed: true } | { error: string };

/** macOS 14 is the first with what it needs. */
export const isHelperSupported = () => process.platform === 'darwin' && Number(release().split('.')[0]) >= 23;

const bundleId = (label: string) => `${label}.screen`;

const plist = (label: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${bundleId(label)}</string>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundleDisplayName</key><string>${NAME}</string>
  <key>CFBundleExecutable</key><string>screen</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>P2AService</key><string>${label}</string>
</dict>
</plist>
`;

function run(command: string, args: string[], timeout = TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout }, (error, _, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve()));
  });
}

/** Next to the built program, or in this repository. */
function readSource(): { file: string; text: string } {
  const name = 'ScreenHelper.swift';
  const file = [join(import.meta.dirname, name), join(import.meta.dirname, '..', 'mac', name)].find(existsSync)!;
  return { file, text: readFileSync(file, 'utf8') };
}

const builds = new Map<string, Promise<string>>();

/** Compiles the app, unless it is there already. The permission belongs to this exact build, so it is kept as long as possible. */
export function buildHelper(dir: string, label = LABEL): Promise<string> {
  let build = builds.get(dir);
  if (!build) {
    build = compile(dir, label).finally(() => builds.delete(dir));
    builds.set(dir, build);
  }
  return build;
}

async function compile(dir: string, label: string): Promise<string> {
  const folder = join(dir, 'screen');
  const app = join(folder, `${NAME}.app`);
  const stamp = join(folder, 'source.sha256');
  const source = readSource();
  const hash = createHash('sha256').update(source.text).update(plist(label)).digest('hex');
  if (existsSync(app) && existsSync(stamp) && readFileSync(stamp, 'utf8') === hash) return app;

  // Without them, "swiftc" would open a window that offers to install them.
  await run('/usr/bin/xcode-select', ['-p']).catch(() => {
    throw new Error("To show this Mac's screen, install Apple's command line tools on it first: xcode-select --install");
  });
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(folder, 'build-'));
  try {
    const contents = join(staging, 'new.app', 'Contents');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    writeFileSync(join(contents, 'Info.plist'), plist(label));
    const program = join(contents, 'MacOS', 'screen');
    await run('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-parse-as-library', '-o', program, source.file], BUILD_TIMEOUT_MS);
    // The hardened runtime keeps other programs from loading their code into it.
    await run('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', join(staging, 'new.app')]);
    await forgetPermission(label); // that of an earlier build is void, but would still be shown as granted
    rmSync(app, { recursive: true, force: true });
    renameSync(join(staging, 'new.app'), app);
    writeFileSync(stamp, hash);
    return app;
  } catch (error) {
    throw new Error(`Could not build the app that takes pictures of the screen: ${(error as Error).message.split('\n')[0]}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

const forgetPermission = (label: string) => run('/usr/bin/tccutil', ['reset', 'ScreenCapture', bundleId(label)]).catch(() => {});

export async function removeHelper(dir: string): Promise<void> {
  if (process.platform !== 'darwin' || !existsSync(join(dir, 'screen'))) return;
  await forgetPermission(LABEL);
  rmSync(join(dir, 'screen'), { recursive: true, force: true });
}

/** Starts the app and returns its answer, which comes through a socket. The app checks who is at this end of it. */
export async function askHelper(app: string, request: string[], signal?: AbortSignal): Promise<HelperReply> {
  const folder = mkdtempSync(join(tmpdir(), 'p2a-')); // of this user only
  const path = join(folder, 's');
  const server = createServer();
  try {
    return await new Promise<HelperReply>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The computer could not take a picture of its screen.')), TIMEOUT_MS);
      const abort = () => reject(signal!.reason);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      signal?.throwIfAborted();
      signal?.addEventListener('abort', abort, { once: true });
      server.maxConnections = 1;
      server.on('error', reject).on('connection', (socket) => {
        let text = '';
        socket.setEncoding('utf8').on('error', reject);
        socket.on('data', (data) => {
          text += data;
          if (text.length > MAX_REPLY) socket.destroy(new Error('Unexpected answer.'));
        });
        socket.on('end', () => {
          done();
          try {
            resolve(JSON.parse(text) as HelperReply);
          } catch {
            reject(new Error('The computer could not take a picture of its screen.'));
          }
        });
      });
      // "open" makes it a program of its own. As a child of this process, it would need the permission of Node.js.
      server.listen(path, () => void run('/usr/bin/open', ['-g', '-n', app, '--args', path, ...request]).catch(reject));
    });
  } finally {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
