#!/usr/bin/env node
// Stands in for the Claude CLI: same flags, records, and permission protocol.
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
if (args.join(' ') === 'agents --json') {
  console.log(process.env.FAKE_CLAUDE_RUNNING ?? '[]');
  process.exit(0);
}
const required = '-p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio';
if (!args.join(' ').startsWith(required)) {
  console.error(`bad flags: ${args.join(' ')}`);
  process.exit(9);
}
const out = (value) => console.log(JSON.stringify(value));
const resumed = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'claude-session';
const session = args.includes('--fork-session') ? `copy-of-${resumed}` : resumed;
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const event = (e, parent = null) => out({ type: 'stream_event', event: e, session_id: session, parent_tool_use_id: parent });
const say = (text, parent) => event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, parent);
const newBlock = () => event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
const askFor = async (tool_name, input, id = 'r1') => {
  out({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name, input, tool_use_id: `t-${id}` } });
  return (await read()).response;
};

const text = (await read()).message.content;
out({ type: 'system', subtype: 'init', session_id: session });
const denials = [];
if (args.includes('--fail')) {
  out({ type: 'result', subtype: 'success', is_error: true, result: 'Credit balance is too low', session_id: session });
  process.exitCode = 1;
} else {
  newBlock();
  if (text === 'ask') {
    const input = { command: 'rm -r build' };
    const answer = await askFor('Bash', input);
    say(`${answer.request_id} ${JSON.stringify(answer.response)}`);
    if (answer.response.behavior === 'deny') denials.push({ tool_name: 'Bash', tool_use_id: 't-r1' });
  } else if (text === 'flags') {
    say(args.slice(required.split(' ').length).join(' ') || 'none');
  } else if (text === 'question') {
    say((await askFor('AskUserQuestion', { questions: [] })).response.message);
  } else if (text === 'withdraw') {
    out({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'x' }, tool_use_id: 't' } });
    setTimeout(() => {
      out({ type: 'control_cancel_request', request_id: 'r1' });
      say('withdrawn');
      out({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: session });
    }, 50);
    await lines.next();
    process.exit(0);
  } else {
    say('Look');
    say('ing.');
    say('SUBAGENT', 'toolu_1');
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] }, parent_tool_use_id: null });
    newBlock();
    say(`${text} via ${session}${text === 'where' ? ` in ${process.cwd()}` : ''}`);
    denials.push({ tool_name: 'Write', tool_use_id: 'other' });
  }
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ignored', session_id: session, permission_denials: denials });
}
await lines.next(); // the real CLI also stays until its input closes
