#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { decodePairingCode, encodePairingCode, randomBytes, randomId, toBase64Url, WEB_APP } from '@phone-to-agent/protocol';
import qrcode from 'qrcode-terminal';
import { findAgents, isInstalled } from './agents/detect.ts';
import { agentNames, type AgentConfig, type AgentType } from './agents/index.ts';
import { killAllChildren } from './agents/process.ts';
import { stopTerminalAgents } from './agents/terminal.ts';
import {
  isBackgroundInstalled,
  isBackgroundSupported,
  isRunningInBackground,
  loadShellEnvironment,
  removeBackground,
  setStartsAtLogin,
  startBackground,
  startsAtLogin,
  stopBackground,
} from './background.ts';
import { connect, registerAgent, signIn, unregisterAgent } from './blocks.ts';
import { JOIN_RESULT, joinOverSsh, type JoinRequest, type JoinResult, redact } from './computers.ts';
import { claimInstance, readStatus } from './instance.ts';
import { hasScreen, openInBrowser, servePairingPage, startDetached } from './pairing-page.ts';
import { askHelper, buildHelper, isHelperSupported, removeHelper } from './screen-helper.ts';
import { BridgeServer } from './server.ts';
import { installSkill, removeSkill } from './skill.ts';
import { Store } from './store.ts';
import { commandLineOf, detachSupervisor, isWindows, killOnWindows, supervise } from './windows.ts';

const HELP = `Phone to Agent: reach the agents on this computer from your phone.

  phone-to-agent install              Set up, start in the background, and pair a phone
  phone-to-agent uninstall [--yes]    Stop, and remove everything it stored

  phone-to-agent status [--json]      Show what is running
  phone-to-agent start | stop | restart
  phone-to-agent autostart on|off     Start at login, or not (default: on)
  phone-to-agent logs                 Show the end of the log
  phone-to-agent run                  Run in this terminal instead of in the background

  phone-to-agent pair                 Pair another phone
  phone-to-agent add-computer <user@server> [--name <name>]
                                      Set up another computer over SSH. Your phones get it by themselves
  phone-to-agent devices              List paired phones
  phone-to-agent revoke <device>      Remove a phone

  phone-to-agent allow-screen         Mac only: let your phones see the screen of this computer

  phone-to-agent agents               List agents. Installed ones are found automatically
  phone-to-agent add <type> [options] [-- extra agent arguments]
      types: ${Object.keys(agentNames).join(', ')}
      --cwd <folder>    Folder the agent works in (default: current folder)
      --id <id>         Short unique id (default: the type)
      --name <name>     Name shown on the phone
      --no-approvals    claude only: no auto mode, and refuse what needs permission instead of asking
      --jsonl           custom only: the command prints JSON lines
  phone-to-agent remove <id>          Remove an agent

Examples:
  phone-to-agent add claude --id website --cwd ~/code/website
  phone-to-agent add custom --id echo --name Echo -- node ./my-agent.js
`;

// Node.js may be a private copy, and npm and npx are next to it.
process.env.PATH = [process.env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter);

const PAIRING_MINUTES = 10;
/** Codes that go from computer to phone without being shown anywhere, for when the user next opens the app. */
const INVITATION_DAYS = 7;
const store = new Store();

// Coding agents may run commands in a terminal too. They must not see pairing codes.
const isAgent = Boolean(process.env.CLAUDECODE || process.env.CODEX_THREAD_ID || process.env.CODEX_CI);
const isAttended = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !isAgent;
/** Whether the user in this terminal also sees the screen of this computer. */
const isAtScreen = () => !process.env.SSH_CONNECTION && hasScreen();

async function setUp(computerName = hostname().replace(/\.local$/, '')): Promise<void> {
  let apiKey = process.env.BLOCKS_API_KEY?.trim();
  if (apiKey && !apiKey.startsWith('bk_')) throw new Error('BLOCKS_API_KEY is not a Blocks API key. They start with "bk_".');
  if (!apiKey) {
    console.log('Sign in to Blocks.ai in your browser, or create a free account. It carries the encrypted messages to your phone.\n');
    apiKey = await signIn(isAttended && !isAtScreen() ? 'terminal' : 'browser');
  }
  const agentName = `p2a_${nodeRandomBytes(8).toString('hex')}`;
  console.log('Setting up this computer...');
  await registerAgent(agentName, apiKey);
  store.writeConfig({ agentName, apiKey, computerName, agents: [] });
}

const wrapperFile = () => join(store.dir, 'bin', isWindows ? 'phone-to-agent.cmd' : 'phone-to-agent');

/** The command as users and agents have to type it. On Windows, this form works in PowerShell and in Git Bash. */
function wrapperCommand(): string {
  if (!isWindows) return wrapperFile();
  const path = wrapperFile().replaceAll('\\', '/');
  return path.includes(' ') ? `& "${path}"` : path;
}

const ownCommand = () => [process.execPath, realpathSync(process.argv[1]!)];

const pairedPhones = () => store.listDevices().filter((device) => device.pairedAt);

/** A command that works from anywhere, also without npm's folder in the PATH. */
function writeWrapper(): void {
  mkdirSync(join(store.dir, 'bin'), { recursive: true, mode: 0o700 });
  if (isWindows) {
    const quote = (text: string) => `"${text.replaceAll('%', '%%')}"`;
    const command = ownCommand().map(quote).join(' ');
    // Without this, cmd.exe misreads names with letters such as "é".
    const encoding = /^[ -~]*$/.test(command + store.dir) ? '' : '@chcp 65001 >nul\r\n';
    writeFileSync(wrapperFile(), `${encoding}@set ${quote(`P2A_HOME=${store.dir}`)} & ${command} %*\r\n`);
    return;
  }
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const command = ownCommand().map(quote).join(' ');
  writeFileSync(wrapperFile(), `#!/bin/sh\nP2A_HOME=${quote(store.dir)} exec ${command} "$@"\n`, { mode: 0o700 });
}

/** Goes online in this process. Resolves with a function that goes offline, or undefined if already running. */
async function goOnline(): Promise<(() => void) | undefined> {
  const config = store.readConfig();
  const instance = await claimInstance(store.dir);
  if (!instance) return undefined;
  let disconnect = () => {};
  const offline = () => {
    killAllChildren();
    stopTerminalAgents();
    disconnect();
    instance.release();
  };
  const stop = () => {
    offline();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (process.send) process.on('message', stop).on('disconnect', stop); // the supervisor on Windows
  disconnect = await connect(config, new BridgeServer(store, () => findAgents(store)));
  instance.setStatus('online');
  console.log(`${config.computerName} is online.`);
  return offline;
}

async function run(): Promise<void> {
  if (rest[0] === '--background') loadShellEnvironment();
  findAgents(store);
  if (!(await goOnline())) throw new Error('Already running. See: phone-to-agent status');
}

const setupLog = () => join(store.dir, 'setup.log');
const setupPid = () => join(store.dir, 'setup.pid');
const IN_BACKGROUND = '--in-background';

/** The process that waits for the user to sign in. */
function findSetup(): number | undefined {
  if (!existsSync(setupPid())) return undefined;
  const pid = Number(readFileSync(setupPid(), 'utf8'));
  // Another program may have the same id by now.
  if (isWindows) return commandLineOf(pid).includes(IN_BACKGROUND) ? pid : undefined;
  const { stdout } = spawnSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  return stdout?.includes(IN_BACKGROUND) ? pid : undefined;
}

const readSetupLog = () => redact(readFileSync(setupLog(), 'utf8')).trim();

/**
 * For coding agents: signing in takes longer than their commands may run, and they cannot talk to
 * the user meanwhile. So this returns once the browser is open, and the rest goes on by itself.
 */
async function installUnattended(): Promise<void> {
  if (!hasScreen()) {
    console.log('This computer has no screen to sign in on. The user has to do one thing: run this in a terminal of their own,');
    console.log(`and follow it. It ends with a QR code to scan with the phone.\n\n  ${wrapperCommand()} install`);
    return;
  }
  if (!findSetup()) {
    const log = openSync(setupLog(), 'w', 0o600);
    const args = [process.argv[1]!, 'install', IN_BACKGROUND];
    const child = spawn(process.execPath, args, { detached: true, windowsHide: true, stdio: ['ignore', log, log] });
    child.unref();
    writeFileSync(setupPid(), String(child.pid), { mode: 0o600 });
  }
  // Up to 90 seconds, because the sign-in program may have to be downloaded first.
  const findLink = () => /https:\/\/\S+(?=\s)/.exec(readSetupLog())?.[0];
  for (let i = 0; i < 180 && findSetup() && !findLink(); i++) await sleep(500);
  if (!findSetup() && !store.hasConfig()) throw new Error(readSetupLog());
  const link = findLink();
  console.log(`Almost done. Tell the user these two steps. Nothing else is needed, and there is nothing to wait for:

  1. Sign in to Blocks.ai in the browser window that just opened on this computer. An account is free.
     If a page then asks for an organization, choose one.
  2. Then a QR code appears there. Scan it with the phone's camera.
${link ? `\nIf no window opened, this link does the same, in a browser on this computer:\n${link}\n` : ''}
If the user is not at this computer, they can instead run this in a terminal of their own:
  ${wrapperCommand()} install

If the user says that it did not work, look at: ${wrapperCommand()} status`);
}

/** Does whatever is still missing, so it can be repeated, e.g. after an update. */
async function install(): Promise<void> {
  writeWrapper();
  if (!store.hasConfig()) {
    if (!isAttended && !process.env.BLOCKS_API_KEY && !rest.includes(IN_BACKGROUND)) return installUnattended();
    const waiting = isAttended ? findSetup() : undefined;
    if (waiting && isWindows) killOnWindows(waiting);
    else if (waiting) process.kill(-waiting); // with the sign-in it started, which this one replaces
    await setUp();
  }
  findAgents(store);
  const { agents } = store.readConfig();
  console.log(`Agents found: ${agents.map((agent) => agent.name).join(', ') || 'none yet. They appear once they are installed'}.`);
  const phones = pairedPhones().map((device) => JSON.stringify(device.name));
  const isPaired = phones.length > 0;
  const alreadyPaired = `\nAlready paired with ${phones.join(', ')}. To pair another phone: ${wrapperCommand()} pair`;

  if (!isBackgroundSupported()) {
    console.log('It cannot run in the background here, so it runs in this terminal. That needs macOS, Windows, or Linux with systemd.');
    if (!(await readStatus(store.dir))) await goOnline();
    if (isPaired) console.log(alreadyPaired);
    else await pair(isAtScreen());
    console.log('Keep this terminal open. Press Ctrl+C to go offline.');
    return;
  }
  await start();
  installSkill();
  if (!isPaired) await pair(isAtScreen());
  if (isInstalled('claude')) console.log('\nClaude sessions that are open now: restart them (claude --continue) to write into them from your phone. New ones are ready.');
  console.log(`\nInstalled. To manage it, use: ${wrapperCommand()} help`);
  if (isPaired) console.log(alreadyPaired);
}

async function start(): Promise<void> {
  store.readConfig();
  if (!isBackgroundSupported()) throw new Error('This needs macOS, Windows, or Linux with systemd. Use "run" with your own service manager.');
  if (!(await isRunningInBackground()) && (await readStatus(store.dir))) {
    throw new Error('It is running in a terminal. Stop it there with Ctrl+C first.');
  }
  writeWrapper();
  console.log('Starting in the background...');
  const [node, script] = ownCommand() as [string, string];
  // On a Mac, the service may see the screen. This keeps other programs from attaching a debugger to it.
  const options = process.platform === 'darwin' ? ['--disable-sigusr1'] : [];
  await startBackground({ command: [node, ...options, script, 'run', '--background'], path: process.env.PATH ?? '', home: store.dir, log: logFile() });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if ((await readStatus(store.dir)) === 'online') {
      console.log(`Online.${startsAtLogin() ? ' It also starts when you log in to this computer.' : ''}`);
      if (process.platform === 'darwin') console.log('This Mac stays awake for it while it is plugged in.');
      return;
    }
  }
  throw new Error(`It did not come online. See: phone-to-agent logs`);
}

const logFile = () => join(store.dir, 'bridge.log');

async function waitUntilStopped(): Promise<void> {
  for (let i = 0; i < 20 && (await readStatus(store.dir)); i++) await sleep(250);
  if (await readStatus(store.dir)) throw new Error('It is running in a terminal. Stop it there with Ctrl+C first.');
}

async function stop(): Promise<void> {
  const wasRunning = await readStatus(store.dir);
  await stopBackground();
  await waitUntilStopped();
  const again = isBackgroundInstalled() && startsAtLogin() ? ' It starts again at the next login; to prevent that: autostart off' : '';
  console.log(`${wasRunning ? 'Stopped.' : 'It was not running.'}${again}`);
}

function autostart(action: string | undefined): void {
  if (action !== 'on' && action !== 'off') throw new Error('Use: phone-to-agent autostart on|off');
  if (!isBackgroundInstalled()) throw new Error('It is not installed. Run: phone-to-agent install');
  setStartsAtLogin(action === 'on');
  console.log(action === 'on' ? 'It starts at login.' : 'It no longer starts at login. If it is running now, it keeps running.');
}

async function uninstall(): Promise<void> {
  if (!rest.includes('--yes')) {
    if (!isAttended) throw new Error('This removes all settings and pairings. Confirm with the user, then add --yes.');
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question('Remove Phone to Agent, with its settings and pairings? Your agents are not touched. [y/N] ');
    prompt.close();
    if (!/^y/i.test(answer.trim())) return;
  }
  await removeBackground();
  await waitUntilStopped();
  if (store.hasConfig()) {
    const { agentName, apiKey } = store.readConfig();
    if (!(await unregisterAgent(agentName, apiKey))) {
      console.log(`Could not remove "${agentName}" from your Blocks account. You can do that at https://app.blocks.ai`);
    }
  }
  removeSkill();
  await removeHelper(store.dir);
  store.removeAll();
  console.log('Removed. The Blocks API key still exists; delete it at https://app.blocks.ai/manage/api-keys');
}

async function status(): Promise<void> {
  if (!store.hasConfig()) {
    const isWaiting = Boolean(findSetup());
    if (rest.includes('--json')) console.log(JSON.stringify({ installed: false, waitingForSignIn: isWaiting }));
    else if (isWaiting) console.log('Waiting for the user to sign in to Blocks.ai in the browser on this computer.');
    else {
      if (existsSync(setupLog())) console.log(`${readSetupLog()}\n`);
      console.log('Not set up. Run: phone-to-agent install');
    }
    return;
  }
  const { computerName, agents } = store.readConfig();
  const state = (await readStatus(store.dir)) ?? 'offline';
  const isInBackground = isBackgroundInstalled() && (await isRunningInBackground());
  const atLogin = isBackgroundInstalled() && startsAtLogin();
  const phones = pairedPhones();
  if (rest.includes('--json')) {
    const list = agents.map(({ id, name, type, cwd }) => ({ id, name, type, cwd }));
    const devices = phones.map(({ id, name, pairedAt }) => ({ id, name, pairedAt }));
    console.log(JSON.stringify({ installed: true, computer: computerName, state, background: isInBackground, autostart: atLogin, agents: list, phones: devices }, null, 2));
    return;
  }
  console.log(`${computerName}: ${state}${isInBackground ? ', in the background' : ''}. ${atLogin ? 'Starts' : 'Does not start'} at login.`);
  console.log(`Agents: ${agents.map((agent) => agent.name).join(', ') || 'none'}`);
  console.log(`Phones: ${phones.map((device) => device.name).join(', ') || 'none. Run: phone-to-agent pair'}`);
}

function logs(): void {
  if (!existsSync(logFile())) return console.log('There is no log yet.');
  console.log(readFileSync(logFile(), 'utf8').trimEnd().split('\n').slice(-50).join('\n'));
}

function createCode(minutes: number) {
  const { agentName, apiKey, computerName } = store.readConfig();
  const deviceId = randomId();
  const secret = randomBytes(32);
  const pendingUntil = Date.now() + minutes * 60_000;
  store.writeDevice({ id: deviceId, name: 'Pending', key: toBase64Url(secret), pendingUntil });
  return { code: encodePairingCode({ agentName, apiKey, deviceId, secret, computerName }), computerName, deviceId, pendingUntil };
}

/** Creates a pairing code. It is removed when this process ends, unless a phone used it. */
function createPairing() {
  const { code, computerName, deviceId, pendingUntil } = createCode(PAIRING_MINUTES);

  const cancel = () => {
    if (store.readDevice(deviceId)?.pendingUntil) store.removeDevice(deviceId);
  };
  process.once('exit', cancel);
  const interrupt = () => process.exit(130);
  process.once('SIGINT', interrupt);
  /** Resolves with the name of the phone. */
  const wait = async (): Promise<string> => {
    try {
      while (Date.now() < pendingUntil) {
        await sleep(500);
        const device = store.readDevice(deviceId);
        if (!device) break;
        if (!device.pendingUntil) return device.name;
      }
    } finally {
      process.off('SIGINT', interrupt);
      cancel();
    }
    throw new Error('The pairing code has expired. Run "phone-to-agent pair" for a new one.');
  };
  return { code, link: `${WEB_APP}#${code}`, computerName, wait };
}

/** `onPage` is for the installation: the user is in the browser already, because of the sign-in. */
async function pair(onPage = false): Promise<void> {
  store.readConfig();
  if (!(await readStatus(store.dir))) throw new Error('This computer is offline. Run: phone-to-agent start');
  if (!isAttended) {
    // Probably a coding agent. What is printed here would go to its model provider.
    if (!hasScreen()) {
      console.log(`There is no screen here to show the code on. Ask the user to run this in a terminal of their own:\n\n  ${wrapperCommand()} pair`);
      return;
    }
    const url = await startDetached([process.execPath, process.argv[1]!, 'pairing-page']);
    if (!openInBrowser(url)) throw new Error(`Could not open the browser. Ask the user to run this in a terminal: ${wrapperCommand()} pair`);
    console.log('A page with a QR code has opened on this computer. Tell the user to scan it with the phone camera within 10 minutes.');
    console.log('To check whether it worked: phone-to-agent devices');
    return;
  }
  const { code, link, computerName, wait } = createPairing();
  if (onPage) {
    const page = await servePairingPage(link, code, computerName, PAIRING_MINUTES);
    if (openInBrowser(page.url)) {
      console.log("\nLast step: scan the QR code in your browser with your phone's camera.");
      const phone = wait();
      await page.finish(await phone.then((name) => `Paired with ${name}`, (error: Error) => error.message));
      console.log(`Paired with ${JSON.stringify(await phone)}.`);
      return;
    }
    void page.finish('');
  }
  qrcode.generate(link, { small: true });
  console.log("Scan this with your phone's camera to use the web app, or with the Phone to Agent app.");
  console.log(`Or paste this code in the app:\n\n${code}\n`);
  console.log(`Keep it private: it gives access to your agents. It works once, for ${PAIRING_MINUTES} minutes.`);
  console.log(`Paired with ${JSON.stringify(await wait())}.`);
}

/** Runs detached, for `pair`. Prints the address of the page and nothing else. */
async function showPairingPage(): Promise<void> {
  process.stdout.on('error', () => {}); // nobody listens after the first line
  const { code, link, computerName, wait } = createPairing();
  const page = await servePairingPage(link, code, computerName, PAIRING_MINUTES);
  console.log(page.url);
  await page.finish(await wait().then((name) => `Paired with ${name}`, (error: Error) => error.message));
  process.exit(0);
}

/** Sets up another computer, and lets the phones that are paired here pair with it. */
async function addComputer(): Promise<void> {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { name: { type: 'string' } } });
  const [destination] = positionals;
  if (!destination || positionals.length > 1) throw new Error('Use: phone-to-agent add-computer <user@server> [--name <name>]');
  const { apiKey } = store.readConfig();
  const phones = pairedPhones();
  if (!phones.length) throw new Error('Pair a phone with this computer first. Run: phone-to-agent pair');
  if (!(await readStatus(store.dir))) throw new Error('This computer is offline, so it cannot tell your phone. Run: phone-to-agent start');

  console.log(`Setting up ${destination}. This can take a few minutes.`);
  const { computerName, codes, agents } = await joinOverSsh(destination, isAttended, { apiKey, phones: phones.length, computerName: values.name });
  const until = Date.now() + INVITATION_DAYS * 24 * 60 * 60_000;
  phones.forEach(({ id }, index) => {
    const device = store.readDevice(id); // may have been removed in the meantime
    const code = codes[index];
    if (!device || !code) return;
    const invitation = { code, deviceId: decodePairingCode(code).deviceId, until };
    store.writeDevice({ ...device, invitations: [...(device.invitations ?? []).filter((other) => other.until > Date.now()), invitation] });
  });
  console.log(`\n${computerName} is online. Agents: ${agents.join(', ') || 'none yet. They appear once they are installed there'}.`);
  console.log(`It appears by itself in the app on ${phones.map(({ name }) => name).join(', ')}, a few seconds after the app is opened. There is nothing to scan.`);
}

/** The other side of `add-computer`: runs on the new computer, and is not for users. */
async function joinAccount(): Promise<void> {
  let input = '';
  for await (const data of process.stdin) input += data;
  const request = JSON.parse(input) as JoinRequest;
  if (!isBackgroundSupported()) {
    throw new Error(
      process.platform === 'darwin'
        ? 'It cannot run in the background there, because nobody is logged in on the screen of that Mac. Log in there first.'
        : 'It cannot run in the background there. That needs systemd, with services for users.',
    );
  }
  loadShellEnvironment();
  writeWrapper();
  if (!store.hasConfig()) {
    process.env.BLOCKS_API_KEY = request.apiKey;
    await setUp(request.computerName);
  } else if (request.computerName) store.writeConfig({ ...store.readConfig(), computerName: request.computerName });
  delete process.env.BLOCKS_API_KEY;
  findAgents(store);
  await start();
  installSkill();
  const { agents, computerName } = store.readConfig();
  const codes = Array.from({ length: Math.min(request.phones, 50) }, () => createCode(INVITATION_DAYS * 24 * 60).code);
  const result: JoinResult = { computerName, codes, agents: agents.map((agent) => agent.name) };
  console.log(`${JOIN_RESULT}${JSON.stringify(result)}`);
}

async function allowScreen(): Promise<void> {
  if (process.platform !== 'darwin') return console.log('Only a Mac needs this.');
  if (!isHelperSupported()) throw new Error('This needs macOS 14 or later.');
  console.log('Preparing the app "Phone to Agent Screen"...');
  const reply = await askHelper(await buildHelper(store.dir), ['allow']);
  if ('allowed' in reply) return console.log('Ready. Tap "Screen" in the app on your phone.');
  if (!('error' in reply) || reply.error !== 'not-allowed') throw new Error('It is allowed, but the computer could not take a picture of its screen.');
  console.log(`macOS asks for your permission on the screen of this computer. Turn on "Phone to Agent Screen" in
System Settings > Privacy & Security > Screen & System Audio Recording. "node" does not need it.
To check that it works, run this again.`);
}

function devices(): void {
  const list = store.listDevices();
  if (!list.length) console.log('No phones paired.');
  for (const { id, name, pairedAt } of list) console.log(`${id}  ${JSON.stringify(name)}  ${pairedAt ?? 'waiting to pair'}`);
}

function revoke(id: string | undefined): void {
  if (!id || !store.listDevices().some((device) => device.id === id)) throw new Error('Unknown device. See: phone-to-agent devices');
  store.removeDevice(id);
  console.log('Removed. This phone can no longer talk to your agents.');
  console.log('It still holds your Blocks API key. If the phone was lost, also disable the key at');
  console.log('https://app.blocks.ai/manage/api-keys');
}

function listAgents(): void {
  for (const { id, name, type, cwd, command, args } of store.readConfig().agents) {
    console.log(`${id}  ${name}  (${[command ?? type, ...(args ?? [])].join(' ')})  ${cwd}`);
  }
}

function add(argv: string[]): void {
  const split = argv.indexOf('--');
  const extra = split < 0 ? [] : argv.slice(split + 1);
  const { values, positionals } = parseArgs({
    args: split < 0 ? argv : argv.slice(0, split),
    allowPositionals: true,
    options: { cwd: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' }, jsonl: { type: 'boolean' }, 'no-approvals': { type: 'boolean' } },
  });
  const type = positionals[0] as AgentType;
  if (positionals.length !== 1 || !Object.hasOwn(agentNames, type)) {
    throw new Error(`Choose one agent type: ${Object.keys(agentNames).join(', ')}`);
  }
  const config = store.readConfig();
  const id = values.id ?? type;
  if (config.agents.some((agent) => agent.id === id)) throw new Error(`There already is an agent "${id}". Pick another --id.`);
  const cwd = resolve(values.cwd ?? '.');
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`${cwd} is not a folder.`);

  const agent: AgentConfig = { id, name: values.name ?? (values.id ? `${agentNames[type]} (${id})` : agentNames[type]), type, cwd };
  if (type === 'custom') {
    const [command, ...args] = extra;
    if (!command) throw new Error('Give the command after "--", e.g.: add custom --id echo -- node ./my-agent.js');
    Object.assign(agent, { command, args, output: values.jsonl ? 'jsonl' : 'text' });
  } else {
    if (values.jsonl) throw new Error('--jsonl is only for custom agents.');
    if (values['no-approvals'] && type !== 'claude') throw new Error('--no-approvals is only for claude.');
    if (values['no-approvals']) agent.approvals = false;
    if (extra.length) agent.args = extra;
    if (!isInstalled(type)) console.log(`Note: "${type}" is not installed yet.`);
  }
  const removed = config.removed?.filter((other) => other !== type);
  store.writeConfig({ ...config, agents: [...config.agents, agent], removed });
  console.log(`Added ${agent.name}, working in ${cwd}. Refresh the app to see it.`);
}

function remove(id: string | undefined): void {
  const config = store.readConfig();
  const agents = config.agents.filter((agent) => agent.id !== id);
  if (agents.length === config.agents.length) throw new Error('Unknown agent. See: phone-to-agent agents');
  const types = config.agents.filter((agent) => agent.id === id).map((agent) => agent.type);
  const gone = types.filter((type) => !agents.some((agent) => agent.type === type));
  store.writeConfig({ ...config, agents, removed: [...(config.removed ?? []), ...gone] });
  console.log(`Removed ${id}.`);
}

const [command = 'install', ...rest] = process.argv.slice(2);
const commands: Record<string, () => void | Promise<void>> = {
  install,
  uninstall,
  status,
  // Services that were installed by earlier versions use "start --background".
  start: () => (rest[0] === '--background' ? run() : start()),
  stop,
  restart: start,
  autostart: () => autostart(rest[0]),
  logs,
  run,
  pair: () => pair(),
  'pairing-page': showPairingPage,
  'add-computer': addComputer,
  join: joinAccount,
  'allow-screen': allowScreen,
  devices,
  revoke: () => revoke(rest[0]),
  agents: listAgents,
  add: () => add(rest),
  remove: () => remove(rest[0]),
  // Runs the bridge on Windows. Not for users.
  supervise: () => (rest.includes('--detach') ? detachSupervisor() : supervise()),
  help: () => console.log(HELP),
};

try {
  const name = ['--help', '-h'].includes(command) ? 'help' : command;
  if (!Object.hasOwn(commands, name)) throw new Error(`Unknown command "${name}". See: phone-to-agent help`);
  await commands[name]!();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
