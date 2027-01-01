/** Connects the bridge to Blocks: registration and the task loop. */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentCard, AgentInstanceHandle } from '@blocks-network/sdk';
import { RECEIVED, type SealedEvent } from '@phone-to-agent/protocol';
import { isInstalled } from './agents/detect.ts';
import { commandLine } from './agents/process.ts';
import { chooseInBrowser } from './pairing-page.ts';
import type { BridgeServer } from './server.ts';
import type { Config } from './store.ts';
import { isWindows, killOnWindows, npxOnWindows } from './windows.ts';

// High, because chats that wait for an approval or in a queue occupy a slot, and so does the answer.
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

/** The command line of the Blocks CLI, through npx if it is not installed. */
function blocksCommand(args: string[]) {
  if (isInstalled('blocks')) return commandLine('blocks', args);
  const viaNpx = ['--yes', '@blocks-network/cli', ...args];
  return isWindows ? { command: process.execPath, args: [npxOnWindows(), ...viaNpx] } : { command: 'npx', args: viaNpx };
}

function blocks(args: string[], options: Parameters<typeof spawnSync>[2]) {
  const line = blocksCommand(args);
  return spawnSync(line.command, line.args, { ...options, windowsHide: true });
}

async function withTemporaryFolder<T>(use: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
  try {
    return await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Where the user answers the questions of the Blocks CLI: in the browser on this computer, or in this
 * terminal, with the browser on another device.
 */
export type SignInMode = 'browser' | 'terminal';

/** Signs in to Blocks in the browser and returns a new API key. */
export function signIn(mode: SignInMode): Promise<string> {
  return withTemporaryFolder(async (dir) => {
    // Signing in changes the active profile of the Blocks CLI. Put it back afterwards.
    const profiles = blocks(['profile', 'list'], { encoding: 'utf8' });
    const active = /^\* (\S+)/m.exec(String(profiles.stdout))?.[1];
    const args = ['login', '--network', '--profile', 'phone-to-agent', '--write-env', '--dir', dir];
    const isDone = await signInWithAnswers(args, mode);
    if (active) blocks(['profile', 'use', active], { stdio: 'ignore' });
    const file = join(dir, '.env'); // missing if signing in did not finish
    const apiKey = existsSync(file) && /^BLOCKS_API_KEY=["']?(bk_\w+)/m.exec(readFileSync(file, 'utf8'))?.[1];
    if (!isDone || !apiKey) throw new Error('Signing in to Blocks did not finish. Run the same command to try again.');
    return apiKey;
  });
}

/** The organizations in the question of the Blocks CLI, once it is complete. */
export function parseOrganizations(output: string): { number: string; name: string }[] | undefined {
  if (!/Enter number:\s*$/.test(output)) return undefined;
  const question = output.slice(output.lastIndexOf('organizations'));
  return [...question.matchAll(/^\s*\[(\d+)\] (.+?)(?: \([0-9a-f-]{36}\))?\s*$/gm)].map(([, number, name]) => ({ number: number!, name: name! }));
}

async function signInWithAnswers(args: string[], mode: SignInMode): Promise<boolean> {
  const line = blocksCommand(args);
  const login = spawn(line.command, line.args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const controller = new AbortController();
  const { signal } = controller;
  const ended = new Promise<boolean>((resolve) => {
    login.on('error', () => resolve(false));
    login.on('exit', (code) => resolve(code === 0));
  }).finally(() => controller.abort());
  login.stdin.on('error', () => {});
  if (mode === 'terminal') {
    console.log(`This computer has no browser to show. There are two ways to continue:

A. If your phone is already paired with another computer, press Ctrl+C here, and run this on that computer instead.
   There is no signing in and no code to scan:

     ~/.phone-to-agent/bin/phone-to-agent add-computer ${userInfo().username}@${hostname()}

   (or whatever address you use for ssh)

B. Otherwise, sign in here:
   1. Open the link below in the browser of your laptop or phone, and sign in.
   2. The last page will NOT load. That is expected: its address starts with http://127.0.0.1
   3. Copy that whole address from the address bar, paste it here, and press Enter.
`);
  }
  let output = '';
  login.stdout.setEncoding('utf8').on('data', (text: string) => {
    process.stdout.write(text);
    output += text;
    const organizations = parseOrganizations(output);
    if (!organizations) return;
    output = '';
    if (mode !== 'browser') return; // the user sees the question
    chooseInBrowser('Which Blocks organization should Phone to Agent use?', organizations.map(({ name }) => name), signal)
      .then((index) => login.stdin.write(`${organizations[index]!.number}\n`))
      .catch((error: Error) => {
        console.log(error.message);
        if (isWindows && login.pid) killOnWindows(login.pid);
        else login.kill();
      });
  });
  if (mode === 'browser') return ended;

  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (!signal.aborted) {
      const answer = (await prompt.question('', { signal })).trim();
      if (/^\d+$/.test(answer)) login.stdin.write(`${answer}\n`);
      else if (/^http:\/\/(127\.0\.0\.1|localhost):\d+\/callback\?\S+$/.test(answer)) await fetch(answer).catch(() => {});
      else if (answer) console.log('That is not the right address. It starts with http://127.0.0.1');
    }
  } catch {
    // Signed in, or gave up.
  } finally {
    prompt.close();
  }
  return ended;
}

/** Removes the bridge from the user's Blocks account. */
export function unregisterAgent(agentName: string, apiKey: string): Promise<boolean> {
  return withTemporaryFolder((cwd) => {
    const args = ['unregister', agentName, '--yes', '--api-key-stdin'];
    return blocks(args, { cwd, input: `${apiKey}\n`, encoding: 'utf8' }).status === 0;
  });
}

/** Registers the bridge as a private, free agent. */
export function registerAgent(agentName: string, apiKey: string): Promise<void> {
  return withTemporaryFolder((dir) => {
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

interface EventStream {
  write(event: SealedEvent): void;
  end(): Promise<void>;
}

/** A stream that takes events before it is open. Live events are optional: without them, the result still arrives. */
export function openStream(create: () => Promise<EventStream>): EventStream {
  let early: SealedEvent[] = [];
  let stream: EventStream | undefined;
  let isBroken = false;
  const fail = (error: unknown) => {
    if (!isBroken) console.warn(`No live events for this request: ${error instanceof Error ? error.message : String(error)}`);
    isBroken = true;
    early = [];
  };
  const write = (event: SealedEvent) => {
    if (isBroken) return;
    if (!stream) return void early.push(event);
    try {
      stream.write(event);
    } catch (error) {
      fail(error);
    }
  };
  const opened = create().then((created) => {
    stream = created;
    for (const event of early) write(event);
    early = [];
  }, fail);
  return {
    write,
    end: async () => {
      await opened;
      await stream?.end();
    },
  };
}

/** The phone gives up after 40 seconds without a sign. */
const REPEAT_AFTER_MS = [3000, 10_000, 25_000];

/**
 * Tells the phone that the request has arrived. The SDK on the phone misses what is said while it still connects, so
 * this is repeated. Returns a function that ends that.
 */
export function acknowledge(report: (status: string) => void): () => void {
  report(RECEIVED);
  const timers = REPEAT_AFTER_MS.map((delay) => setTimeout(() => report(RECEIVED), delay));
  return () => timers.forEach((timer) => clearTimeout(timer));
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
      // Opening the stream takes a few round trips. The agent starts in the meantime, and early events wait.
      const stream = ctx?.hasStream ? openStream(() => ctx.createStream({ maxLatencyMs: 50 })) : undefined;
      let stopRepeating = () => {};
      try {
        const chunks = await server.handle(text, signal, (event) => stream?.write(event), () => {
          if (ctx) stopRepeating = acknowledge((status) => ctx.reportStatus(status));
        });
        return { artifacts: chunks.map((data) => ({ data, mimeType: 'text/plain', outputId: 'result' })) };
      } finally {
        stopRepeating();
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
