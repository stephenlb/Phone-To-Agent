/** Connects the bridge to Blocks: registration and the task loop. */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentCard, AgentInstanceHandle } from '@blocks-network/sdk';
import { RECEIVED } from '@phone-to-agent/protocol';
import type { BridgeServer } from './server.ts';
import type { Config } from './store.ts';

// High, because chats that wait for an approval occupy a slot, and so does the answer.
const CONCURRENCY = 32;

/** Visible to Blocks, so it says nothing about the computer or its agents. */
function agentCard(agentName: string): AgentCard {
  return {
    identity: {
      agentName,
      displayName: 'Phone to Agent bridge',
      description: 'Private, end-to-end encrypted bridge between a phone and the agents on one computer.',
      version: '0.1.0',
      provider: { organization: 'Phone to Agent' },
    },
    capabilities: { taskKinds: ['request'] },
    io: {
      inputs: [{ id: 'request', description: 'Encrypted request', contentType: 'text/plain', required: true }],
      outputs: [{ id: 'result', description: 'Encrypted result', contentType: 'text/plain', guaranteed: true }],
    },
    streams: { _default: { direction: 'outbound', format: 'events', description: 'Encrypted live events' } },
    tags: [{ id: 'phone-to-agent', name: 'Phone to Agent' }],
    runtime: { handler: './handler.js', concurrency: CONCURRENCY, expectedInstances: 1 },
  };
}

type SpawnOptions = Parameters<typeof spawnSync>[2];

/** Runs the Blocks CLI, through npx if it is not installed. */
function blocks(args: string[], options: SpawnOptions) {
  const result = spawnSync('blocks', args, options);
  if ((result.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') return result;
  return spawnSync('npx', ['--yes', '@blocks-network/cli', ...args], options);
}

function withTemporaryFolder<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Signs in to Blocks in the browser and returns a new API key. With `isRemote`, the browser may be
 * on another device. Its last page then does not load, so the user copies its address over instead.
 */
export async function signIn(isRemote: boolean): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
  try {
    // Signing in changes the active profile of the Blocks CLI. Put it back afterwards.
    const profiles = blocks(['profile', 'list'], { encoding: 'utf8' });
    const active = /^\* (\S+)/m.exec(String(profiles.stdout))?.[1];
    const args = ['login', '--network', '--profile', 'phone-to-agent', '--write-env', '--dir', dir];
    const isDone = isRemote ? await signInRemotely(args) : blocks(args, { stdio: 'inherit' }).status === 0;
    if (active) blocks(['profile', 'use', active], { stdio: 'ignore' });
    let env = '';
    try {
      env = readFileSync(join(dir, '.env'), 'utf8');
    } catch {
      // No file: signing in did not finish.
    }
    const apiKey = /^BLOCKS_API_KEY=["']?(bk_\w+)/m.exec(env)?.[1];
    if (!isDone || !apiKey) throw new Error('Signing in to Blocks did not finish. Run the same command to try again.');
    return apiKey;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function signInRemotely(args: string[]): Promise<boolean> {
  const [command, first] = spawnSync('blocks', ['--version']).error ? ['npx', ['--yes', '@blocks-network/cli']] as const : ['blocks', []] as const;
  const login = spawn(command, [...first, ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
  const ended = new Promise<boolean>((resolve) => {
    login.on('error', () => resolve(false));
    login.on('exit', (code) => resolve(code === 0));
  });
  const controller = new AbortController();
  void ended.then(() => controller.abort());
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  console.log('Open the link below on any device and sign in. If the last page then does not load, copy its address and paste it here.');
  try {
    while (!controller.signal.aborted) {
      const address = (await prompt.question('', { signal: controller.signal })).trim();
      if (!address) continue;
      if (/^http:\/\/(127\.0\.0\.1|localhost):\d+\/callback\?\S+$/.test(address)) await fetch(address).catch(() => {});
      else console.log('That is not the right address. It starts with http://127.0.0.1');
    }
  } catch {
    // Signed in, or gave up.
  } finally {
    prompt.close();
  }
  return ended;
}

/** Removes the bridge from the user's Blocks account. */
export function unregisterAgent(agentName: string, apiKey: string): boolean {
  return withTemporaryFolder((cwd) => {
    const args = ['unregister', agentName, '--yes', '--api-key-stdin'];
    return blocks(args, { cwd, input: `${apiKey}\n`, encoding: 'utf8' }).status === 0;
  });
}

/** Registers the bridge as a private, free agent. */
export function registerAgent(agentName: string, apiKey: string): void {
  withTemporaryFolder((dir) => {
    writeFileSync(join(dir, 'agent-card.json'), JSON.stringify(agentCard(agentName)));
    // The CLI insists on a handler file, although the bridge runs its own.
    writeFileSync(join(dir, 'handler.js'), 'export default async () => ({ artifacts: [] });\n');
    // The key goes through stdin so it never shows up in the process list.
    const args = ['register', '--api-key-stdin', '--no-input'];
    const result = blocks(args, { cwd: dir, input: `${apiKey}\n`, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const output = `${result.stdout}\n${result.stderr}`.replaceAll(apiKey, '***').trim();
      throw new Error(`Could not register with Blocks:\n${output}`);
    }
  });
}

/**
 * The SDK returns before it can receive tasks, and tasks sent in between arrive
 * about 20 seconds late. It also only logs it if connecting fails.
 */
async function waitUntilReachable(pubnub: AgentInstanceHandle['pubnub']): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Could not connect to Blocks. Check the internet connection.')), 30_000);
    const listener = {
      status: ({ category }: { category?: string }) => {
        if (category !== 'PNConnectedCategory') return;
        clearTimeout(timer);
        pubnub.removeListener(listener);
        resolve();
      },
    };
    pubnub.addListener(listener);
  });
  await sleep(500); // lets Blocks notice
}

/** Goes online. Resolves with a function that disconnects. */
export async function connect(config: Config, server: BridgeServer): Promise<() => void> {
  process.env.BLOCKS_API_KEY = config.apiKey; // the SDK only reads it from here
  process.env.LOG_LEVEL ??= 'warn';
  const { startAgentInstance } = await import('@blocks-network/sdk');
  const instance = await startAgentInstance({
    agentName: config.agentName,
    card: agentCard(config.agentName),
    concurrency: CONCURRENCY,
    expectedInstances: 1,
    handler: async (task, ctx) => {
      const text = task.requestParts?.find((part) => part.partId === 'request')?.text ?? '';
      const signal = ctx?.cancelSignal ?? new AbortController().signal;
      const stream = ctx?.hasStream ? await ctx.createStream({ maxLatencyMs: 50 }) : undefined;
      try {
        const handling = server.handle(text, signal, (event) => stream?.write(event));
        // Tells the phone that the computer is online. By now, `progress` knows about the request too.
        ctx?.reportStatus(RECEIVED);
        const chunks = await handling;
        return { artifacts: chunks.map((data) => ({ data, mimeType: 'text/plain', outputId: 'result' })) };
      } finally {
        await stream?.end();
      }
    },
  });
  try {
    await waitUntilReachable(instance.pubnub);
  } catch (error) {
    instance.stop();
    throw error;
  }
  return () => instance.stop();
}
