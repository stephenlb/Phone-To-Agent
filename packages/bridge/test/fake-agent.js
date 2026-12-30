#!/usr/bin/env node
// Stands in for real agent CLIs. FAKE selects whose output format to print.
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const [kind, ...rest] = args;
const input = readFileSync(0, 'utf8');
const out = (value) => console.log(JSON.stringify(value));
const after = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);

if (input === 'env') {
  process.stdout.write(JSON.stringify({ key: process.env.BLOCKS_API_KEY ?? null, id: process.env.P2A_CONVERSATION_ID, isNew: process.env.P2A_NEW_CONVERSATION }));
} else if (input.startsWith('hang ')) {
  writeFileSync(input.slice(5), String(process.pid));
  setInterval(() => {}, 1000);
} else if (kind === 'exec') {
  const mode = rest.find((arg) => arg === 'resume' || arg === 'fork');
  const resumed = mode ? rest[rest.indexOf(mode) + 1] : 'codex-session';
  const session = mode === 'fork' ? `copy-of-${resumed}` : resumed;
  out({ type: 'thread.started', thread_id: session });
  out({ type: 'item.completed', item: { type: 'error', message: 'just a warning' } });
  out({ type: 'item.started', item: { type: 'command_execution', command: 'ls' } });
  out({ type: 'item.completed', item: { type: 'agent_message', text: 'One.' } });
  out({ type: 'item.completed', item: { type: 'agent_message', text: `${input} via ${session}` } });
  if (input === 'fail') out({ type: 'turn.failed', error: { message: 'model not found' } });
} else if (kind === 'run') {
  const session = after('--session') ?? 'ses_1';
  out({ type: 'tool_use', sessionID: session, part: { tool: 'read', state: { input: { filePath: 'a.txt' } } } });
  out({ type: 'text', sessionID: session, part: { type: 'text', text: `${input} via ${session}` } });
} else if (kind === '--print') {
  const session = after('--session-id');
  out({ type: 'session', id: session });
  out({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'overloaded, retrying' } });
  out({ type: 'tool_execution_start', toolName: 'bash', args: { command: 'ls' } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_start' } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: `${input} via ${session}` } });
  out({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
} else if (kind === 'jsonl') {
  out({ type: 'tool', name: 'lookup', detail: 'x' });
  out({ type: 'text', text: 'Hel' });
  process.stdout.write('{"type":"text","text":"lo \u2028 there"}');
} else {
  process.stdout.write(`echo: ${input}`);
  if (input === 'fail') { console.error('boom'); process.exitCode = 3; }
}
