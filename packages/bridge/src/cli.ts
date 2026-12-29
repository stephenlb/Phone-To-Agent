#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { encodePairingCode, randomBytes, randomId, toBase64Url } from '@phone-to-agent/protocol';
import qrcode from 'qrcode-terminal';
import { agentNames, type AgentConfig, type AgentType } from './agents/index.ts';
import { killAllChildren } from './agents/process.ts';
import { stopTerminalAgents } from './agents/terminal.ts';
import { connect, registerAgent } from './blocks.ts';
import { BridgeServer } from './server.ts';
import { Store } from './store.ts';

const HELP = `Phone to Agent: chat with the agents on this computer from your phone.

  phone-to-agent init                 Set up this computer
  phone-to-agent start                Go online (keep this running)
  phone-to-agent pair                 Show a QR code to pair a phone
  phone-to-agent devices              List paired phones
  phone-to-agent revoke <device>      Remove a phone

  phone-to-agent agents               List agents
  phone-to-agent add <type> [options] [-- extra agent arguments]
      types: ${Object.keys(agentNames).join(', ')}
      --cwd <folder>    Folder the agent works in (default: current folder)
      --id <id>         Short unique id (default: the type)
      --name <name>     Name shown on the phone
      --jsonl           custom only: the command prints JSON lines
  phone-to-agent remove <id>          Remove an agent

Examples:
  phone-to-agent add claude --id website --cwd ~/code/website -- --permission-mode acceptEdits
  phone-to-agent add custom --id echo --name Echo -- node ./my-agent.js
`;

const PAIRING_MINUTES = 10;
const store = new Store();

function isInstalled(command: string): boolean {
  return spawnSync('which', [command]).status === 0;
}

/** Reads a line without echoing it. */
async function askSecret(question: string): Promise<string> {
  process.stdout.write(question);
  const { stdin } = process;
  if (stdin.isTTY) stdin.setRawMode(true);
  let value = '';
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') return value.trim();
        if (char === '\u0003') process.exit(130);
        value = char === '\u007f' ? value.slice(0, -1) : value + char;
      }
    }
    return value.trim();
  } finally {
    if (stdin.isTTY) stdin.setRawMode(false);
    process.stdout.write('\n');
  }
}

async function init(): Promise<void> {
  if (store.hasConfig()) throw new Error(`Already set up in ${store.dir}.`);
  const apiKey =
    process.env.BLOCKS_API_KEY?.trim() ||
    (await askSecret('Blocks API key (create one at https://app.blocks.ai/manage/api-keys): '));
  if (!apiKey.startsWith('bk_')) throw new Error('A Blocks API key starts with "bk_".');

  const agentName = `p2a_${nodeRandomBytes(8).toString('hex')}`;
  console.log('Registering this computer as a private agent on Blocks...');
  registerAgent(agentName, apiKey);

  const types = (Object.keys(agentNames) as AgentType[]).filter((type) => type !== 'custom' && isInstalled(type));
  const agents = types.map((type): AgentConfig => ({ id: type, name: agentNames[type], type, cwd: homedir() }));
  store.writeConfig({ agentName, apiKey, computerName: hostname().replace(/\.local$/, ''), agents });

  console.log(`Done. Agents found: ${agents.map((agent) => agent.name).join(', ') || 'none'}.`);
  console.log(`They work in ${homedir()}. Use "add" to set up an agent for a project folder.`);
  console.log('\nNext: run "start", then run "pair" in a second terminal.');
}

async function start(): Promise<void> {
  const config = store.readConfig();
  let disconnect = () => {};
  const stop = () => {
    killAllChildren();
    stopTerminalAgents();
    disconnect();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  disconnect = await connect(config, new BridgeServer(store));
  console.log(`${config.computerName} is online with: ${config.agents.map((agent) => agent.name).join(', ') || 'no agents'}`);
  console.log('Press Ctrl+C to go offline.');
}

async function pair(): Promise<void> {
  const config = store.readConfig();
  const deviceId = randomId();
  const secret = randomBytes(32);
  const pendingUntil = Date.now() + PAIRING_MINUTES * 60_000;
  store.writeDevice({ id: deviceId, name: 'Pending', key: toBase64Url(secret), pendingUntil });
  const { agentName, apiKey, computerName } = config;
  const code = encodePairingCode({ agentName, apiKey, deviceId, secret, computerName });

  qrcode.generate(code, { small: true });
  console.log('Scan this with the app, or paste this code:\n');
  console.log(`${code}\n`);
  console.log(`Keep it private: it contains your Blocks API key. It pairs one phone and expires in ${PAIRING_MINUTES} minutes.`);
  console.log('Waiting for the phone ("start" must be running)...');

  const cancel = () => {
    if (store.readDevice(deviceId)?.pendingUntil) store.removeDevice(deviceId);
  };
  process.on('SIGINT', () => {
    cancel();
    process.exit(130);
  });
  while (Date.now() < pendingUntil) {
    await sleep(500);
    const device = store.readDevice(deviceId);
    if (!device) break;
    if (!device.pendingUntil) {
      console.log(`Paired with ${JSON.stringify(device.name)}.`);
      return;
    }
  }
  cancel();
  throw new Error('The pairing code has expired. Run "pair" again.');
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
    options: { cwd: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' }, jsonl: { type: 'boolean' } },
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

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, () => void | Promise<void>> = {
  init,
  start,
  pair,
  devices,
  revoke: () => revoke(rest[0]),
  agents: listAgents,
  add: () => add(rest),
  remove: () => remove(rest[0]),
};

try {
  const run = command && Object.hasOwn(commands, command) ? commands[command] : undefined;
  if (run) {
    await run();
    // `init` may leave stdin open; `start` keeps running on purpose.
    if (command !== 'start') process.stdin.unref?.();
  } else {
    console.log(HELP);
    if (command && !['help', '--help', '-h'].includes(command)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
