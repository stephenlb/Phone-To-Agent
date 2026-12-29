#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { encodePairingCode, randomBytes, randomId, toBase64Url } from '@phone-to-agent/protocol';
import qrcode from 'qrcode-terminal';
import { agentNames, type AgentConfig, type AgentType } from './agents/index.ts';
import { killAllChildren } from './agents/process.ts';
import { stopTerminalAgents } from './agents/terminal.ts';
import {
  installBackground,
  isBackgroundInstalled,
  isBackgroundSupported,
  loadShellEnvironment,
  permanentScript,
  removeBackground,
} from './background.ts';
import { connect, registerAgent, signIn } from './blocks.ts';
import { claimInstance, readStatus } from './instance.ts';
import { BridgeServer } from './server.ts';
import { Store } from './store.ts';

const HELP = `Phone to Agent: chat with the agents on this computer from your phone.

  phone-to-agent                      Set up, go online, and pair a phone

  phone-to-agent pair                 Pair another phone
  phone-to-agent devices              List paired phones
  phone-to-agent revoke <device>      Remove a phone

  phone-to-agent agents               List agents
  phone-to-agent add <type> [options] [-- extra agent arguments]
      types: ${Object.keys(agentNames).join(', ')}
      --cwd <folder>    Folder the agent works in (default: current folder)
      --id <id>         Short unique id (default: the type)
      --name <name>     Name shown on the phone
      --no-approvals    claude only: refuse what needs permission instead of asking on the phone
      --jsonl           custom only: the command prints JSON lines
  phone-to-agent remove <id>          Remove an agent

  phone-to-agent status               Show whether this computer is online
  phone-to-agent background on|off    Run in the background and at login
  phone-to-agent start                Go online in this terminal, without questions

Examples:
  phone-to-agent add claude --id website --cwd ~/code/website
  phone-to-agent add custom --id echo --name Echo -- node ./my-agent.js
`;

const PAIRING_MINUTES = 10;
const store = new Store();

function isInstalled(command: string): boolean {
  return spawnSync('which', [command]).status === 0;
}

async function askYesNo(question: string): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return !/^n/i.test((await prompt.question(`${question} [Y/n] `)).trim());
  } finally {
    prompt.close();
  }
}

function setUp(): void {
  let apiKey = process.env.BLOCKS_API_KEY?.trim();
  if (apiKey && !apiKey.startsWith('bk_')) throw new Error('BLOCKS_API_KEY is not a Blocks API key. They start with "bk_".');
  if (!apiKey) {
    if (!process.stdin.isTTY) throw new Error('Run this in a terminal, or set BLOCKS_API_KEY.');
    console.log('Your phone reaches this computer through Blocks.ai. Sign in or create a free account in your browser.\n');
    apiKey = signIn();
  }
  const agentName = `p2a_${nodeRandomBytes(8).toString('hex')}`;
  console.log('Setting up this computer...');
  registerAgent(agentName, apiKey);

  const types = (Object.keys(agentNames) as AgentType[]).filter((type) => type !== 'custom' && isInstalled(type));
  const agents = types.map((type): AgentConfig => ({ id: type, name: agentNames[type], type, cwd: homedir() }));
  store.writeConfig({ agentName, apiKey, computerName: hostname().replace(/\.local$/, ''), agents });
  console.log(`Agents found: ${agents.map((agent) => agent.name).join(', ') || 'none. Install one, then use "add"'}.`);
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
  disconnect = await connect(config, new BridgeServer(store));
  instance.setStatus('online');
  console.log(`${config.computerName} is online.`);
  return offline;
}

async function start(): Promise<void> {
  if (!(await goOnline())) throw new Error('Already running. See: phone-to-agent status');
}

/** The default command: does whatever is still missing. */
async function up(): Promise<void> {
  if (!store.hasConfig()) setUp();
  const running = await readStatus(store.dir);
  const offline = running ? undefined : await goOnline();
  if (running) console.log('This computer is online.');

  if (!store.listDevices().some((device) => device.pairedAt)) await pair();
  else if (running) console.log('To pair another phone: phone-to-agent pair\nAll commands: phone-to-agent help');

  if (!offline) return;
  if (process.stdin.isTTY && isBackgroundSupported() && !isBackgroundInstalled()) {
    const awake = process.platform === 'darwin' ? ' This also keeps your Mac awake while it is plugged in.' : '';
    console.log(`\nTo reach your agents any time, this can run in the background and start at login.${awake}`);
    if (await askYesNo('Turn that on?')) {
      offline();
      await backgroundOn();
      process.exit(0);
    }
  }
  console.log('Keep this terminal open. Press Ctrl+C to go offline.');
}

async function backgroundOn(): Promise<void> {
  store.readConfig();
  if (!isBackgroundSupported()) throw new Error('This needs macOS, or Linux with systemd. Use "start" with your own service manager.');
  if (!isBackgroundInstalled() && (await readStatus(store.dir))) {
    throw new Error('It is running in another terminal. Stop it there with Ctrl+C first.');
  }
  console.log('Starting in the background...');
  const script = permanentScript(process.argv[1]!, store.dir);
  const log = join(store.dir, 'bridge.log');
  installBackground({ command: [process.execPath, script, 'start', '--background'], path: process.env.PATH ?? '', home: store.dir, log });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if ((await readStatus(store.dir)) === 'online') {
      console.log('Done. It is online and starts at login. To turn that off: phone-to-agent background off');
      return;
    }
  }
  throw new Error(`It did not come online. See ${log}`);
}

async function background(action: string | undefined): Promise<void> {
  if (action === 'on') await backgroundOn();
  else if (action === 'off') {
    removeBackground();
    console.log('Turned off. This computer is no longer reachable unless you start it in a terminal.');
  } else throw new Error('Use: phone-to-agent background on|off');
}

async function status(): Promise<void> {
  const config = store.readConfig();
  const state = (await readStatus(store.dir)) ?? 'offline';
  console.log(`${config.computerName}: ${state}${isBackgroundInstalled() ? ', runs in the background' : ''}`);
  console.log(`Agents: ${config.agents.map((agent) => agent.name).join(', ') || 'none'}`);
  console.log(`Phones: ${store.listDevices().filter((device) => device.pairedAt).map((device) => device.name).join(', ') || 'none'}`);
}

async function pair(): Promise<void> {
  const { agentName, apiKey, computerName } = store.readConfig();
  if (!(await readStatus(store.dir))) throw new Error('This computer is offline. Run: phone-to-agent');
  const deviceId = randomId();
  const secret = randomBytes(32);
  const pendingUntil = Date.now() + PAIRING_MINUTES * 60_000;
  store.writeDevice({ id: deviceId, name: 'Pending', key: toBase64Url(secret), pendingUntil });
  const code = encodePairingCode({ agentName, apiKey, deviceId, secret, computerName });

  qrcode.generate(code, { small: true });
  console.log(`Scan this with the Phone to Agent app, or paste this code:\n\n${code}\n`);
  console.log(`Keep it private: it gives access to your agents. It works once, for ${PAIRING_MINUTES} minutes.`);

  const cancel = () => {
    if (store.readDevice(deviceId)?.pendingUntil) store.removeDevice(deviceId);
  };
  process.once('exit', cancel);
  const interrupt = () => process.exit(130);
  process.once('SIGINT', interrupt);
  try {
    while (Date.now() < pendingUntil) {
      await sleep(500);
      const device = store.readDevice(deviceId);
      if (!device) break;
      if (!device.pendingUntil) {
        console.log(`Paired with ${JSON.stringify(device.name)}.`);
        return;
      }
    }
  } finally {
    process.off('SIGINT', interrupt);
    cancel();
  }
  throw new Error('The pairing code has expired. Run "phone-to-agent pair" for a new one.');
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
  store.writeConfig({ ...config, agents: [...config.agents, agent] });
  console.log(`Added ${agent.name}, working in ${cwd}. Refresh the app to see it.`);
}

function remove(id: string | undefined): void {
  const config = store.readConfig();
  const agents = config.agents.filter((agent) => agent.id !== id);
  if (agents.length === config.agents.length) throw new Error('Unknown agent. See: phone-to-agent agents');
  store.writeConfig({ ...config, agents });
  console.log(`Removed ${id}.`);
}

const [command = 'up', ...rest] = process.argv.slice(2);
const commands: Record<string, () => void | Promise<void>> = {
  up,
  start: () => {
    if (rest[0] === '--background') loadShellEnvironment();
    return start();
  },
  status,
  background: () => background(rest[0]),
  pair,
  devices,
  revoke: () => revoke(rest[0]),
  agents: listAgents,
  add: () => add(rest),
  remove: () => remove(rest[0]),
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
