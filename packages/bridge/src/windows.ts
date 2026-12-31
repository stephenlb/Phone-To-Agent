/**
 * What is different on Windows. There, the bridge runs under a small supervisor without a window, which
 * starts at login through the user's own registry. That needs no administrator, unlike a service.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const isWindows = process.platform === 'win32';

/** Windows has no sockets in folders. Only this user can write to the pipe. */
export const pipeName = (dir: string, name: string) =>
  `\\\\.\\pipe\\phone-to-agent-${name}-${createHash('sha256').update(resolve(dir).toLowerCase()).digest('hex').slice(0, 16)}`;

// ---------------------------------------------------------------- programs

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Finds a program the way Windows does: by the endings of names that can be run. */
export function findOnWindows(command: string, path = process.env.PATH ?? ''): string | undefined {
  const endings = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean);
  const names = extname(command) ? [command, ...endings.map((ending) => command + ending)] : endings.map((ending) => command + ending);
  const folders = /[\\/]/.test(command) ? [''] : path.split(delimiter).filter(Boolean);
  for (const folder of folders) for (const name of names) if (isFile(join(folder, name))) return join(folder, name);
  return undefined;
}

export interface CommandLine {
  command: string;
  args: string[];
}

/**
 * npm installs programs as .cmd files. Those run in cmd.exe, which can take parts of an argument for
 * commands. So this starts what is behind the file, without cmd.exe.
 */
export function windowsCommandLine(command: string, args: string[]): CommandLine {
  const file = findOnWindows(command);
  if (!file) return { command, args }; // starting it fails with a clear error
  if (/^\.[cm]?js$/i.test(extname(file))) return { command: process.execPath, args: [file, ...args] };
  if (!/^\.(cmd|bat)$/i.test(extname(file))) return { command: file, args };

  const behind = [...readFileSync(file, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+)"[^\r\n"]*%\*/g)].at(-1)?.[1];
  if (behind) {
    const program = join(dirname(file), behind);
    if (isFile(program) && /\.exe$/i.test(program)) return { command: program, args };
    if (isFile(program) && /^(\.[cm]?js)?$/i.test(extname(program))) return { command: process.execPath, args: [program, ...args] };
  }
  const unsafe = [file, ...args].find((text) => /["%^&|<>!\r\n]/.test(text));
  if (unsafe !== undefined) throw new Error(`"${basename(file)}" cannot be started safely with: ${unsafe}`);
  return { command: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', 'call', file, ...args] };
}

/** npx belongs to Node.js, and is a .cmd file too. */
export function npxOnWindows(): string {
  const folders = [dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter)];
  const file = folders.map((folder) => join(folder, 'node_modules', 'npm', 'bin', 'npx-cli.js')).find(isFile);
  if (!file) throw new Error('npx was not found. Install Node.js from https://nodejs.org');
  return file;
}

/** Ends a program and everything that it started. */
export function killOnWindows(pid: number): void {
  spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
}

export function commandLineOf(pid: number): string {
  const script = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Math.trunc(pid)}').CommandLine`;
  return spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
}

/** Folders that installers of agents use, but do not always add to the PATH. */
export function addUsualFolders(): void {
  const usual = [process.env.APPDATA && join(process.env.APPDATA, 'npm'), join(homedir(), '.local', 'bin')];
  const folders = (process.env.PATH ?? '').split(delimiter);
  process.env.PATH = [...new Set([...folders, ...usual])].filter(Boolean).join(delimiter);
}

/** Deletes folders after this process has ended, because Windows does not delete a program that runs. */
export function removeAfterExit(folders: string[], parent: string): void {
  const quote = (text: string) => `'${text.replace(/['\u2018-\u201b]/g, '$&$&')}'`; // PowerShell also takes curly quotes for quotes
  const encode = (script: string) => Buffer.from(script, 'utf16le').toString('base64');
  const removal = `
    Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue
    Start-Sleep 1
    Remove-Item -LiteralPath ${folders.map(quote).join(',')} -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Get-ChildItem -LiteralPath ${quote(parent)} -Force)) { Remove-Item -LiteralPath ${quote(parent)} }`;
  // Windows starts it, without a window, because what this process starts can end together with it.
  const start = `
    $hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $command = 'powershell -NoProfile -WindowStyle Hidden -EncodedCommand ${encode(removal)}'
    $result = Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{ CommandLine = $command; CurrentDirectory = ${quote(homedir())}; ProcessStartupInformation = $hidden }
    exit $result.ReturnValue`;
  const { status } = spawnSync('powershell', ['-NoProfile', '-EncodedCommand', encode(start)], { stdio: 'ignore', windowsHide: true });
  if (status !== 0) console.log(`Some files could not be removed. You can delete this folder: ${parent}`);
}

// -------------------------------------------------------------- background

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'PhoneToAgent';
const RESTART_MS = 30_000;

const home = () => process.env.P2A_HOME ?? join(homedir(), '.phone-to-agent');
const settingsFile = () => join(home(), 'service.json');
const reg = (...args: string[]) => spawnSync('reg', args, { encoding: 'utf8', windowsHide: true });

interface Settings {
  /** Command line of the bridge. */
  command: string[];
  log: string;
}

export const isInstalledOnWindows = () => existsSync(settingsFile());
export const startsAtLoginOnWindows = () => reg('query', RUN_KEY, '/v', RUN_NAME).status === 0;

export function setStartsAtLoginOnWindows(on: boolean): void {
  if (!on && !startsAtLoginOnWindows()) return;
  const { command } = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Settings;
  // conhost --headless: without it, a window would open at every login.
  const line = `conhost.exe --headless "${command[0]}" "${command[1]}" supervise --detach`;
  const result = on ? reg('add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', line, '/f') : reg('delete', RUN_KEY, '/v', RUN_NAME, '/f');
  if (result.status !== 0) throw new Error(`Could not change this: ${result.stderr}`);
}

/** Talks to the supervisor. Resolves with its process id, or undefined if there is none. */
export function askSupervisor(message = ''): Promise<number | undefined> {
  return new Promise((done) => {
    const socket = connect(pipeName(home(), 'supervisor'));
    let pid: number | undefined;
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('close', () => done(pid));
    socket.on('data', (data) => {
      pid = Number(data);
      socket.end(message);
    });
  });
}

export async function startOnWindows({ command, log }: Settings): Promise<void> {
  const isNew = !isInstalledOnWindows();
  const atLogin = isNew || startsAtLoginOnWindows();
  await stopOnWindows();
  writeFileSync(settingsFile(), JSON.stringify({ command, log } satisfies Settings));
  if (atLogin) setStartsAtLoginOnWindows(true);
  detachSupervisor();
}

export function detachSupervisor(): void {
  const { command, log } = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Settings;
  const output = openSync(log, 'a');
  const options = { detached: true, windowsHide: true, cwd: homedir(), stdio: ['ignore', output, output] } as const;
  spawn(command[0]!, [command[1]!, 'supervise'], { ...options, stdio: [...options.stdio] }).unref();
}

export async function stopOnWindows(): Promise<void> {
  const pid = await askSupervisor('stop');
  if (!pid) return;
  for (let i = 0; i < 32; i++) {
    if (!(await askSupervisor())) return;
    await sleep(250);
  }
  killOnWindows(pid);
}

export async function removeOnWindows(): Promise<void> {
  await stopOnWindows();
  if (isInstalledOnWindows()) setStartsAtLoginOnWindows(false);
  rmSync(settingsFile(), { force: true });
}

/** Keeps the bridge running until somebody says "stop". */
export async function supervise(): Promise<void> {
  const { command } = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Settings;
  const [program, ...args] = command as [string, ...string[]];
  let bridge: ReturnType<typeof start> | undefined;
  const start = () => spawn(program, args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true });

  const stop = () => {
    if (!bridge) process.exit(0);
    const { pid } = bridge;
    bridge.removeAllListeners('exit').once('exit', () => process.exit(0));
    bridge.send('stop', () => {}); // lets it say goodbye
    setTimeout(() => {
      if (pid) killOnWindows(pid);
      process.exit(0);
    }, 5000);
  };
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (data) => String(data) === 'stop' && stop());
    socket.write(String(process.pid));
  });
  // Fails if there is a supervisor already.
  await new Promise<void>((done, reject) => server.once('error', reject).listen(pipeName(home(), 'supervisor'), done));

  const run = () => {
    bridge = start();
    bridge.on('error', (error) => console.log(error.message));
    bridge.once('exit', () => {
      bridge = undefined;
      setTimeout(run, RESTART_MS);
    });
  };
  run();
}
