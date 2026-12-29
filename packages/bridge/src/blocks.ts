/** Connects the bridge to Blocks: registration and the task loop. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentCard } from '@blocks-network/sdk';
import type { BridgeServer } from './server.ts';
import type { Config } from './store.ts';

const CONCURRENCY = 8;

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

/** Registers the bridge as a private, free agent using the Blocks CLI. */
export function registerAgent(agentName: string, apiKey: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
  try {
    writeFileSync(join(dir, 'agent-card.json'), JSON.stringify(agentCard(agentName)));
    // The CLI insists on a handler file, although the bridge runs its own.
    writeFileSync(join(dir, 'handler.js'), 'export default async () => ({ artifacts: [] });\n');
    // The key goes through stdin so it never shows up in the process list.
    const args = ['register', '--api-key-stdin', '--no-input'];
    const options = { cwd: dir, input: `${apiKey}\n`, encoding: 'utf8' } as const;
    let result = spawnSync('blocks', args, options);
    if (result.error) result = spawnSync('npx', ['--yes', '@blocks-network/cli', ...args], options);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const output = `${result.stdout}\n${result.stderr}`.replaceAll(apiKey, '***').trim();
      throw new Error(`Could not register with Blocks:\n${output}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
      ctx?.reportStatus('received'); // tells the phone that the computer is online
      const text = task.requestParts?.find((part) => part.partId === 'request')?.text ?? '';
      const signal = ctx?.cancelSignal ?? new AbortController().signal;
      const stream = ctx?.hasStream ? await ctx.createStream({ maxLatencyMs: 50 }) : undefined;
      try {
        const chunks = await server.handle(text, signal, (event) => stream?.write(event));
        return { artifacts: chunks.map((data) => ({ data, mimeType: 'text/plain', outputId: 'result' })) };
      } finally {
        await stream?.end();
      }
    },
  });
  return () => instance.stop();
}
