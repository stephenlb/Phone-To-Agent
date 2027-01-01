/** Adapters that turn each agent CLI into the same small interface. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BridgeEvent } from '@phone-to-agent/protocol';
import { listLoaded, runInCodex } from '../codex-link.ts';
import { picturesIn } from '../attachments.ts';
import { describeApproval } from './approval.ts';
import { type AgentInput, jsonLines, type RunOptions, runProcess } from './process.ts';
import { runTerminalAgent } from './terminal.ts';

export type AgentType = 'claude' | 'codex' | 'opencode' | 'pi' | 'omp' | 'freebuff' | 'custom';

export interface AgentConfig {
  id: string;
  name: string;
  type: AgentType;
  /** Folder the agent works in. */
  cwd: string;
  /** Extra CLI arguments, e.g. a model or permission mode. */
  args?: string[];
  /** Executable to run instead of the default. Required for `custom`. */
  command?: string;
  /** `claude` only. False refuses what needs permission instead of asking on the phone. */
  approvals?: boolean;
  /** `custom` only. How to read stdout. Default: "text". */
  output?: 'text' | 'jsonl';
}

export interface Turn {
  text: string;
  /** The agent's session id from an earlier turn. Undefined for a new conversation. */
  session?: string;
  /** Continue in a copy of the session, because another program has it open. */
  fork?: boolean;
  signal: AbortSignal;
  onEvent: (event: BridgeEvent) => void;
  /** Called as soon as the agent's session id is known. */
  onSession: (session: string) => void;
  /** Asks the user for permission on the phone. */
  askApproval: (tool: string, detail: string, signal: AbortSignal) => Promise<boolean>;
}

/** Runs one turn and resolves with the full reply. */
export type Adapter = (agent: AgentConfig, turn: Turn) => Promise<string>;

/** Collects reply text while forwarding it live. */
class Reply {
  text = '';
  error: string | undefined;
  private readonly turn: Turn;

  constructor(turn: Turn) {
    this.turn = turn;
  }

  append(text: string): void {
    if (!text) return;
    this.text += text;
    this.turn.onEvent({ type: 'delta', text });
  }

  /** Starts a new paragraph if there already is text. */
  breakParagraph(): void {
    if (this.text && !this.text.endsWith('\n\n')) this.append(this.text.endsWith('\n') ? '\n' : '\n\n');
  }

  paragraph(text: string): void {
    if (!text) return;
    this.breakParagraph();
    this.append(text);
  }

  tool(name: string, input?: unknown): void {
    this.turn.onEvent({ type: 'tool', name, detail: describeInput(input) });
  }
}

/** Picks the most telling field of a tool call, e.g. the command or file path. */
export function describeInput(input: unknown): string | undefined {
  if (typeof input === 'string') return input.slice(0, 300) || undefined;
  if (typeof input !== 'object' || input === null) return undefined;
  const fields = input as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'file_path', 'filePath', 'path', 'pattern', 'query', 'url', 'description']) {
    if (typeof fields[key] === 'string') return fields[key].slice(0, 300);
  }
  return undefined;
}

/** Runs the agent's command to its end. `lines` gets what it prints. */
async function runCommand(
  agent: AgentConfig,
  turn: Turn,
  reply: Reply,
  args: string[],
  lines: ReturnType<typeof jsonLines>,
  options?: Pick<RunOptions, 'onStart' | 'env'>,
): Promise<{ command: string; stderr: string }> {
  const command = agent.command ?? agent.type;
  const { code, stderr } = await runProcess({ command, args, cwd: agent.cwd, stdin: turn.text, signal: turn.signal, onOutput: lines.push, ...options });
  lines.end();
  if (reply.error) throw new Error(reply.error);
  if (code !== 0) throw new Error(stderr || `${command} exited with code ${code}.`);
  return { command, stderr };
}

async function runJsonAgent(
  agent: AgentConfig,
  turn: Turn,
  reply: Reply,
  args: string[],
  onRecord: (record: any) => void,
  onStart?: (input: AgentInput) => void,
): Promise<string> {
  const { command, stderr } = await runCommand(agent, turn, reply, args, jsonLines(onRecord), { onStart });
  if (!reply.text) throw new Error(`${command} finished without a reply.${stderr ? `\n${stderr}` : ''}`);
  return reply.text;
}

/** Flags that choose how Claude decides about permissions. */
const PERMISSION_FLAG = /^--(permission-mode(=|$)|dangerously-skip-permissions$)/;

const claude: Adapter = (agent, turn) => {
  const reply = new Reply(turn);
  // Streaming input keeps stdin open, so that Claude can ask for permission and wait for the answer.
  const args = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose'];
  args.push('--include-partial-messages', '--permission-prompt-tool', 'stdio', ...(agent.args ?? []));
  // In auto mode, Claude only asks about what looks risky. Not with --no-approvals, which promises to refuse instead.
  if (agent.approvals !== false && !agent.args?.some((arg) => PERMISSION_FLAG.test(arg))) args.push('--permission-mode', 'auto');
  if (turn.session) args.push('--resume', turn.session);
  if (turn.fork) args.push('--fork-session');

  let input: AgentInput;
  const send = (value: unknown) => input.write(`${JSON.stringify(value)}\n`);
  const waiting = new Map<string, AbortController>();
  const answered = new Set<string>();

  const answerPermission = async (id: string, request: any) => {
    const respond = (response: unknown) =>
      send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
    if (request.tool_name === 'AskUserQuestion') {
      answered.add(request.tool_use_id);
      return respond({ behavior: 'deny', message: 'The user is on a phone. Ask your question as plain text and end your turn.' });
    }
    if (agent.approvals === false) {
      return respond({ behavior: 'deny', message: 'This computer does not allow this from the phone.' });
    }
    const controller = new AbortController();
    waiting.set(id, controller);
    const signal = AbortSignal.any([turn.signal, controller.signal]);
    try {
      const allowed = await turn.askApproval(request.tool_name, describeApproval(request.tool_name, request.input), signal);
      answered.add(request.tool_use_id);
      if (!allowed) reply.tool(`${request.tool_name} was denied`);
      respond(allowed ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: 'The user denied this.' });
    } catch {
      // Claude withdrew the request, or the turn was stopped. Nobody waits for an answer.
    } finally {
      waiting.delete(id);
    }
  };

  const onRecord = (record: any) => {
    if (record.type === 'control_request') {
      if (record.request?.subtype === 'can_use_tool') void answerPermission(record.request_id, record.request);
      else {
        const error = 'Not supported.';
        send({ type: 'control_response', response: { subtype: 'error', request_id: record.request_id, error } });
      }
    }
    if (record.type === 'control_cancel_request') waiting.get(record.request_id)?.abort();
    if (record.type === 'system' && record.subtype === 'init') turn.onSession(record.session_id);
    // Subagent output carries a parent id; only the main thread is the reply.
    if (record.parent_tool_use_id) return;
    if (record.type === 'stream_event') {
      const event = record.event;
      if (event.type === 'content_block_start' && event.content_block?.type === 'text') reply.breakParagraph();
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') reply.append(event.delta.text);
    } else if (record.type === 'assistant') {
      for (const block of record.message?.content ?? []) {
        if (block.type === 'tool_use') reply.tool(block.name, block.input);
      }
    } else if (record.type === 'result') {
      if (record.is_error) reply.error = record.result || record.errors?.join('\n') || `Claude stopped: ${record.subtype}`;
      else if (!reply.text) reply.append(record.result ?? '');
      const denials: any[] = record.permission_denials ?? [];
      for (const name of new Set<string>(denials.filter((d) => !answered.has(d.tool_use_id)).map((d) => d.tool_name))) {
        reply.tool(`${name} was blocked`, 'Not allowed by the settings on this computer.');
      }
      input.end(); // lets Claude exit
    }
  };
  return runJsonAgent(agent, turn, reply, args, onRecord, (stdin) => {
    input = stdin;
    const pictures = picturesIn(turn.text).map((file) => ({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: readFileSync(file, 'base64') },
    }));
    const content = pictures.length > 0 ? [{ type: 'text', text: turn.text }, ...pictures] : turn.text;
    send({ type: 'user', message: { role: 'user', content } });
  });
};

/** Reports the tools that Codex uses. Its server says "item/started" and "webSearch", and `codex exec` "item.started" and "web_search". */
function codexTool(reply: Reply, event: string, item: any): void {
  const type = item?.type?.replaceAll('_', '').toLowerCase();
  if (/^item.started$/.test(event)) {
    if (type === 'commandexecution') reply.tool('shell', item.command);
    else if (type === 'mcptoolcall') reply.tool(`${item.server}.${item.tool}`);
  } else if (/^item.completed$/.test(event)) {
    if (type === 'websearch') reply.tool('web search', item.query);
    else if (type === 'filechange') reply.tool('edit', item.changes?.map((change: any) => change.path).join(', '));
  }
}

/** Runs the turn in a session that is open on the computer, so that it shows up there too. */
async function codexWindow(session: string, turn: Turn): Promise<string> {
  const reply = new Reply(turn);
  turn.onSession(session);
  let isStreamed = false;
  await runInCodex(session, turn.text, turn.signal, (method, { item, delta, turn: ended }) => {
    if (method === 'item/agentMessage/delta') {
      if (!isStreamed) reply.breakParagraph();
      isStreamed = true;
      reply.append(delta);
    } else if (method === 'item/completed' && item.type === 'agentMessage') {
      if (!isStreamed) reply.paragraph(item.text);
      isStreamed = false;
    } else if (method.endsWith('/requestApproval')) reply.tool('Asks for permission on the computer');
    else if (method === 'turn/completed' && ended.status === 'failed') reply.error = ended.error?.message ?? 'Codex failed.';
    else if (method === 'turn/completed' && ended.status === 'interrupted') reply.error = 'Stopped on the computer.';
    else codexTool(reply, method, item);
  });
  if (reply.error) throw new Error(reply.error);
  if (!reply.text) throw new Error('Codex finished without a reply.');
  return reply.text;
}

const codex: Adapter = async (agent, turn) => {
  const look = async () => (turn.session ? (await listLoaded()).get(turn.session) : undefined);
  let open = await look();
  // After a turn, Codex takes a moment to become idle, and the next message may be waiting already.
  for (let i = 0; i < 5 && open?.takesMessages && open.state === 'working'; i++) {
    await sleep(300);
    open = await look();
  }
  if (open?.takesMessages) {
    if (open.state !== 'open') throw new Error('The agent is busy on the computer. Wait until it is done, or stop it there.');
    return codexWindow(turn.session!, turn);
  }
  const reply = new Reply(turn);
  const args = ['exec', '--json', '--skip-git-repo-check', ...(agent.args ?? [])];
  if (turn.session) args.push(turn.fork ? 'fork' : 'resume', turn.session);
  args.push(...picturesIn(turn.text).map((file) => `--image=${file}`), '-');
  return runJsonAgent(agent, turn, reply, args, (record) => {
    const item = record.item;
    if (record.type === 'thread.started') turn.onSession(record.thread_id);
    else if (record.type === 'item.completed' && item?.type === 'agent_message') reply.paragraph(item.text);
    else if (record.type === 'turn.failed') reply.error = record.error?.message ?? 'Codex failed.';
    else codexTool(reply, record.type, item);
  });
};

const opencode: Adapter = (agent, turn) => {
  const reply = new Reply(turn);
  const args = ['run', '--format', 'json', ...(agent.args ?? [])];
  if (turn.session) args.push('--session', turn.session);
  let session: string | undefined;
  return runJsonAgent(agent, turn, reply, args, (record) => {
    if (record.sessionID && record.sessionID !== session) turn.onSession((session = record.sessionID));
    if (record.type === 'text') reply.paragraph(record.part?.text);
    else if (record.type === 'tool_use') reply.tool(record.part?.tool, record.part?.state?.input);
    else if (record.type === 'error') {
      reply.error = record.error?.data?.message ?? record.error?.message ?? record.error?.name ?? 'OpenCode failed.';
    }
  });
};

/** Pi, and Oh My Pi (OMP), which is a fork with the same JSON events. */
const pi: Adapter = (agent, turn) => {
  const reply = new Reply(turn);
  const session = turn.session ?? randomUUID();
  const args = ['--print', '--mode', 'json', ...(agent.args ?? []), '--session-id', session];
  return runJsonAgent(agent, turn, reply, args, (record) => {
    if (record.type === 'session') turn.onSession(session);
    else if (record.type === 'message_update') {
      const event = record.assistantMessageEvent;
      if (event?.type === 'text_start') reply.breakParagraph();
      if (event?.type === 'text_delta') reply.append(event.delta);
    } else if (record.type === 'tool_execution_start') reply.tool(record.toolName, record.args);
    else if (record.type === 'message_end' && record.message?.role === 'assistant') {
      // A later message clears the error: the agent retried and recovered.
      reply.error = record.message.stopReason === 'error' ? (record.message.errorMessage ?? 'The model failed.') : undefined;
    }
  });
};

const custom: Adapter = async (agent, turn) => {
  if (!agent.command) throw new Error(`Agent "${agent.id}" has no command.`);
  const reply = new Reply(turn);
  const session = turn.session ?? randomUUID();
  turn.onSession(session);
  const lines =
    agent.output === 'jsonl'
      ? jsonLines((record) => {
          if (record.type === 'text') reply.append(String(record.text ?? ''));
          else if (record.type === 'tool') reply.tool(String(record.name ?? 'tool'), record.detail);
          else if (record.type === 'error') reply.error = String(record.message ?? 'The agent failed.');
        })
      : { push: (text: string) => reply.append(text), end: () => {} };
  const env = { P2A_CONVERSATION_ID: session, P2A_NEW_CONVERSATION: turn.session ? '0' : '1' };
  await runCommand(agent, turn, reply, agent.args ?? [], lines, { env });
  return reply.text;
};

export const adapters: Record<AgentType, Adapter> = {
  claude,
  codex,
  opencode,
  pi,
  omp: pi,
  freebuff: runTerminalAgent,
  custom,
};

export const agentNames: Record<AgentType, string> = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  omp: 'Oh My Pi',
  freebuff: 'Freebuff',
  custom: 'Custom agent',
};
