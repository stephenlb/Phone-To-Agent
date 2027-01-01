/** Runs the bridge in the background and at login: launchd on macOS, systemd on Linux, and see windows.ts. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  addUsualFolders,
  askSupervisor,
  isInstalledOnWindows,
  isWindows,
  removeOnWindows,
  setStartsAtLoginOnWindows,
  startOnWindows,
  startsAtLoginOnWindows,
  stopOnWindows,
} from './windows.ts';

export interface Service {
  /** Command line that starts the bridge. */
  command: string[];
  path: string;
  home: string;
  log: string;
}

export const LABEL = 'com.stephenlb.phone-to-agent';
const UNIT = 'phone-to-agent.service';
const plistFile = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unitFile = () => join(homedir(), '.config', 'systemd', 'user', UNIT);
const domain = () => `gui/${process.getuid!()}`;

function run(command: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return { ok: result.status === 0, output: `${result.stderr ?? ''}${result.stdout ?? ''}`.trim() || String(result.error ?? '') };
}

export function isBackgroundSupported(): boolean {
  if (isWindows) return true;
  if (process.platform === 'darwin') return run('launchctl', ['print', domain()]).ok;
  // Some ways to log in do not set this.
  const runtime = `/run/user/${process.getuid!()}`;
  if (!process.env.XDG_RUNTIME_DIR && existsSync(runtime)) process.env.XDG_RUNTIME_DIR = runtime;
  return process.platform === 'linux' && run('systemctl', ['--user', 'show-environment']).ok;
}

export const isBackgroundInstalled = () => (isWindows ? isInstalledOnWindows() : existsSync(process.platform === 'darwin' ? plistFile() : unitFile()));

const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function launchdPlist({ command, path, home, log }: Service): string {
  // caffeinate -s keeps the Mac awake, but only while it is plugged in.
  const args = ['/usr/bin/caffeinate', '-s', ...command].map((arg) => `    <string>${xml(arg)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(path)}</string>
    <key>P2A_HOME</key><string>${xml(home)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

export function systemdUnit({ command, path, home, log }: Service): string {
  const quote = (text: string) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
  // In ExecStart, unlike in Environment, "$" starts a variable.
  const args = command.map((arg) => quote(arg).replaceAll('$', '$$$$')).join(' ');
  return `[Unit]
Description=Phone to Agent bridge

[Service]
ExecStart=${args}
Environment=${quote(`PATH=${path}`)}
Environment=${quote(`P2A_HOME=${home}`)}
Restart=always
RestartSec=30
StandardOutput=append:${log.replaceAll('%', '%%')}
StandardError=append:${log.replaceAll('%', '%%')}

[Install]
WantedBy=default.target
`;
}

const isMac = process.platform === 'darwin';
const target = () => `${domain()}/${LABEL}`;

export async function isRunningInBackground(): Promise<boolean> {
  if (isWindows) return (await askSupervisor()) !== undefined;
  return isMac ? run('launchctl', ['print', target()]).ok : run('systemctl', ['--user', 'is-active', UNIT]).ok;
}

export function startsAtLogin(): boolean {
  if (isWindows) return startsAtLoginOnWindows();
  return isMac
    ? !new RegExp(`"${LABEL}" => (disabled|true)`).test(run('launchctl', ['print-disabled', domain()]).output)
    : run('systemctl', ['--user', 'is-enabled', UNIT]).ok;
}

export function setStartsAtLogin(on: boolean): void {
  if (isWindows) return setStartsAtLoginOnWindows(on);
  const result = isMac
    ? run('launchctl', [on ? 'enable' : 'disable', target()])
    : run('systemctl', ['--user', on ? 'enable' : 'disable', UNIT]);
  if (!result.ok) throw new Error(`Could not change this: ${result.output}`);
}

/** Writes the service file and starts the service, or restarts it. */
export async function startBackground(service: Service): Promise<void> {
  if (isWindows) return startOnWindows(service);
  const file = isMac ? plistFile() : unitFile();
  const isNew = !existsSync(file);
  mkdirSync(dirname(file), { recursive: true });
  if (isMac) {
    const atLogin = isNew || startsAtLogin();
    await stopBackground();
    writeFileSync(file, launchdPlist(service), { mode: 0o600 });
    run('launchctl', ['enable', target()]); // a disabled service cannot be started at all
    // launchd can need a moment to let go of a previous instance.
    let result = run('launchctl', ['bootstrap', domain(), file]);
    for (let i = 0; !result.ok && i < 10; i++) {
      spawnSync('sleep', ['0.5']);
      result = run('launchctl', ['bootstrap', domain(), file]);
    }
    if (!atLogin) setStartsAtLogin(false);
    if (!result.ok) throw new Error(`Could not start in the background: ${result.output}`);
    return;
  }
  writeFileSync(file, systemdUnit(service), { mode: 0o600 });
  run('systemctl', ['--user', 'daemon-reload']);
  if (isNew) {
    setStartsAtLogin(true);
    if (!run('loginctl', ['enable-linger', userInfo().username]).ok) {
      console.log(`Important: it stops when you log out of this computer. To keep it running: sudo loginctl enable-linger ${userInfo().username}`);
    }
  }
  const result = run('systemctl', ['--user', 'restart', UNIT]);
  if (!result.ok) throw new Error(`Could not start in the background: ${result.output}`);
}

/** Stops the service until the next login. */
export async function stopBackground(): Promise<void> {
  if (isWindows) return stopOnWindows();
  if (isMac) run('launchctl', ['bootout', target()]);
  else run('systemctl', ['--user', 'stop', UNIT]);
}

export async function removeBackground(): Promise<void> {
  if (isWindows) return removeOnWindows();
  await stopBackground();
  if (isMac) {
    run('launchctl', ['enable', target()]); // forget the "autostart off" setting
    rmSync(plistFile(), { force: true });
  } else {
    run('systemctl', ['--user', 'disable', UNIT]);
    rmSync(unitFile(), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
  }
}

/**
 * Services start without the settings from the user's shell profile, but agents may
 * need them, e.g. for API keys. Asks the shell rather than saving secrets to a file.
 */
export function loadShellEnvironment(): void {
  if (isWindows) return addUsualFolders(); // everything else is there already
  const shell = userInfo().shell || process.env.SHELL;
  if (!shell) return;
  const mark = randomUUID();
  const script = `printf %s ${mark}; "${process.execPath}" -p 'JSON.stringify(process.env)'; printf %s ${mark}`;
  const { stdout } = spawnSync(shell, ['-ilc', script], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const env = JSON.parse(stdout.split(mark)[1]!) as Record<string, string>;
    // Over SSH and in services, the PATH lacks what the profile adds, such as the folder of an agent.
    const folders = [process.env.PATH, env.PATH].flatMap((path) => path?.split(delimiter) ?? []);
    process.env.PATH = [...new Set(folders.filter(Boolean))].join(delimiter);
    for (const [name, value] of Object.entries(env)) if (name !== 'BLOCKS_API_KEY') process.env[name] ??= value;
  } catch {
    console.log('Could not read the settings of your shell. Agents run without them.');
  }
}
