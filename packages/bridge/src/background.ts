/** Runs the bridge in the background and at login: launchd on macOS, systemd on Linux. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface Service {
  /** Command line that starts the bridge. */
  command: string[];
  path: string;
  home: string;
  log: string;
}

const LABEL = 'com.stephenlb.phone-to-agent';
const UNIT = 'phone-to-agent.service';
const plistFile = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unitFile = () => join(homedir(), '.config', 'systemd', 'user', UNIT);
const domain = () => `gui/${process.getuid!()}`;

function run(command: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return { ok: result.status === 0, output: `${result.stderr ?? ''}${result.stdout ?? ''}`.trim() || String(result.error ?? '') };
}

export function isBackgroundSupported(): boolean {
  if (process.platform === 'darwin') return run('launchctl', ['print', domain()]).ok;
  return process.platform === 'linux' && run('systemctl', ['--user', 'show-environment']).ok;
}

export const isBackgroundInstalled = () => existsSync(process.platform === 'darwin' ? plistFile() : unitFile());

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

/**
 * Finds a copy of this program that stays in place. `npx` runs from a cache that npm
 * may clean up, so in that case the package is installed into the settings folder.
 */
export function permanentScript(script: string, home: string): string {
  const real = realpathSync(script);
  if (!real.includes(`${join('/', '_npx')}/`)) return real;
  const packed = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
  try {
    const app = join(home, 'app');
    mkdirSync(app, { recursive: true, mode: 0o700 });
    const pack = run('npm', ['pack', dirname(dirname(real)), '--pack-destination', packed, '--ignore-scripts']);
    const archive = readdirSync(packed).find((name) => name.endsWith('.tgz'));
    if (!pack.ok || !archive) throw new Error(`Could not copy the program: ${pack.output}`);
    const install = run('npm', ['install', '--prefix', app, '--no-audit', '--no-fund', join(packed, archive)]);
    if (!install.ok) throw new Error(`Could not install the program: ${install.output}`);
    return join(app, 'node_modules', 'phone-to-agent', 'dist', 'cli.js');
  } finally {
    rmSync(packed, { recursive: true, force: true });
  }
}

export function installBackground(service: Service): void {
  const file = process.platform === 'darwin' ? plistFile() : unitFile();
  mkdirSync(dirname(file), { recursive: true });
  if (process.platform === 'darwin') {
    if (existsSync(file)) removeBackground();
    writeFileSync(file, launchdPlist(service), { mode: 0o600 });
    // launchd can need a moment to let go of a previous instance.
    let result = run('launchctl', ['bootstrap', domain(), file]);
    for (let i = 0; !result.ok && i < 10; i++) {
      spawnSync('sleep', ['0.5']);
      result = run('launchctl', ['bootstrap', domain(), file]);
    }
    if (!result.ok) {
      rmSync(file);
      throw new Error(`Could not start in the background: ${result.output}`);
    }
    return;
  }
  writeFileSync(file, systemdUnit(service), { mode: 0o600 });
  run('systemctl', ['--user', 'daemon-reload']);
  run('systemctl', ['--user', 'enable', UNIT]);
  const result = run('systemctl', ['--user', 'restart', UNIT]);
  if (!result.ok) throw new Error(`Could not start in the background: ${result.output}`);
  if (!run('loginctl', ['enable-linger', userInfo().username]).ok) {
    console.log('Note: it stops when you log out. To keep it running, use: sudo loginctl enable-linger $USER');
  }
}

export function removeBackground(): void {
  if (process.platform === 'darwin') {
    run('launchctl', ['bootout', `${domain()}/${LABEL}`]);
    rmSync(plistFile(), { force: true });
  } else {
    run('systemctl', ['--user', 'disable', '--now', UNIT]);
    rmSync(unitFile(), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
  }
}

/**
 * Services start without the settings from the user's shell profile, but agents may
 * need them, e.g. for API keys. Asks the shell rather than saving secrets to a file.
 */
export function loadShellEnvironment(): void {
  const shell = userInfo().shell || process.env.SHELL;
  if (!shell) return;
  const mark = randomUUID();
  const script = `printf %s ${mark}; "${process.execPath}" -p 'JSON.stringify(process.env)'; printf %s ${mark}`;
  const { stdout } = spawnSync(shell, ['-ilc', script], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const env = JSON.parse(stdout.split(mark)[1]!) as Record<string, string>;
    for (const [name, value] of Object.entries(env)) if (name !== 'BLOCKS_API_KEY') process.env[name] ??= value;
  } catch {
    console.log('Could not read the settings of your shell. Agents run without them.');
  }
}
