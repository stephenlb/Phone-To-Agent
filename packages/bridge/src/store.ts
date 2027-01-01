/** Files under ~/.phone-to-agent. They hold secrets, so everything is owner-only. */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { REPLAY_WINDOW_MS } from '@phone-to-agent/protocol';
import type { AgentConfig } from './agents/index.ts';
import { isWindows, removeAfterExit } from './windows.ts';

export interface Config {
  /** This computer's agent name on Blocks. */
  agentName: string;
  apiKey: string;
  computerName: string;
  agents: AgentConfig[];
  /** Kinds of agents that the user removed, so that they are not found again. */
  removed?: AgentConfig['type'][];
}

export interface Device {
  id: string;
  name: string;
  /** base64url. The one-time pairing secret while pending, the device key once paired. */
  key: string;
  /** Set until the phone claims the pairing code. */
  pendingUntil?: number;
  pairedAt?: string;
  /** Computers that the user added from this one, for the phone to pair with. Secret. */
  invitations?: Invitation[];
}

export interface Invitation {
  code: string;
  deviceId: string;
  until: number;
}

export interface Conversation {
  deviceId: string;
  agentId: string;
  /** The agent's own session id, known once the agent has started. */
  session?: string;
  /** Only for sessions that were started on this computer: the folder they belong to. */
  cwd?: string;
}

export class Store {
  readonly dir: string;
  private conversations: Record<string, Conversation> | undefined;
  private seen: Record<string, number> | undefined;

  constructor(dir = process.env.P2A_HOME ?? join(homedir(), '.phone-to-agent')) {
    this.dir = dir;
  }

  hasConfig(): boolean {
    return existsSync(join(this.dir, 'config.json'));
  }

  readConfig(): Config {
    const config = this.read<Config>('config.json');
    if (!config) throw new Error('Not set up yet. Run: phone-to-agent init');
    return config;
  }

  /** Deletes what this program stored, and nothing else that may be in the folder. */
  removeAll(): void {
    for (const name of ['config.json', 'conversations.json', 'seen.json', 'bridge.log', 'bridge.sock', 'setup.log', 'setup.pid']) {
      rmSync(join(this.dir, name), { force: true });
    }
    if (isWindows) {
      for (const name of ['devices', 'sessions', 'attachments']) rmSync(join(this.dir, name), { recursive: true, force: true });
      return removeAfterExit(['bin', 'app', 'node'].map((name) => join(this.dir, name)), this.dir);
    }
    for (const name of ['devices', 'sessions', 'attachments', 'bin', 'app', 'node']) rmSync(join(this.dir, name), { recursive: true, force: true });
    if (existsSync(this.dir) && readdirSync(this.dir).length === 0) rmdirSync(this.dir);
  }

  writeConfig(config: Config): void {
    this.write('config.json', config);
  }

  // One file per device: `pair` and `revoke` run while `start` is running.

  listDevices(): Device[] {
    const dir = join(this.dir, 'devices');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.read<Device>(join('devices', name))!)
      .filter(Boolean);
  }

  readDevice(id: string): Device | undefined {
    return this.read<Device>(join('devices', `${id}.json`));
  }

  writeDevice(device: Device): void {
    this.write(join('devices', `${device.id}.json`), device);
  }

  removeDevice(id: string): void {
    rmSync(join(this.dir, 'devices', `${id}.json`), { force: true });
    rmSync(join(this.dir, 'attachments', id), { recursive: true, force: true });
  }

  readConversation(id: string): Conversation | undefined {
    this.conversations ??= this.read('conversations.json') ?? {};
    return Object.hasOwn(this.conversations, id) ? this.conversations[id] : undefined;
  }

  /** The agent sessions behind a phone's chats. */
  sessionsOf(deviceId: string): Set<string> {
    this.conversations ??= this.read('conversations.json') ?? {};
    const own = Object.values(this.conversations).filter((conversation) => conversation.deviceId === deviceId);
    return new Set(own.flatMap(({ session }) => session ?? []));
  }

  writeConversation(id: string, conversation: Conversation): void {
    this.readConversation(id);
    this.conversations![id] = conversation;
    this.write('conversations.json', this.conversations);
  }

  hasSeen(requestId: string): boolean {
    this.seen ??= this.read('seen.json') ?? {};
    return Object.hasOwn(this.seen, requestId);
  }

  /** Records a request id. Returns false if it was already used. Survives restarts. */
  markSeen(requestId: string, now = Date.now()): boolean {
    if (this.hasSeen(requestId)) return false;
    this.seen = Object.fromEntries(Object.entries(this.seen!).filter(([, at]) => now - at < REPLAY_WINDOW_MS));
    this.seen[requestId] = now;
    this.write('seen.json', this.seen);
    return true;
  }

  private read<T>(name: string): T | undefined {
    let text: string;
    try {
      text = readFileSync(join(this.dir, name), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    return JSON.parse(text) as T;
  }

  private write(name: string, value: unknown): void {
    const path = join(this.dir, name);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    for (let tries = 0; ; tries++) {
      try {
        return renameSync(temporary, path);
      } catch (error) {
        // Windows refuses while another program reads the file.
        if (!isWindows || tries >= 20) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
  }
}
