/** Adapters that turn each agent CLI into the same small interface. */
import { randomUUID } from 'node:crypto';
import type { BridgeEvent } from '@phone-to-agent/protocol';
import { jsonLines, runProcess } from './process.ts';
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
  /** `custom` only. How to read stdout. Default: "text". */
  output?: 'text' | 'jsonl';
}

export interface Turn {
  text: string;
  /** The agent's session id from an earlier turn. Undefined for a new conversation. */
  session?: string;
  signal: AbortSignal;
  onEvent: (event: BridgeEvent) => void;
  /** Called as soon as the agent's session id is known. */
  onSession: (session: string) => void;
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
function describeInput(input: unknown): string | undefined {
  if (typeof input === 'string') return input.slice(0, 300) || undefined;
  if (typeof input !== 'object' || input === null) return undefined;
  const fields = input as Record<string, unknown>;
  for (const key of ['command', 'cmd', 'file_path', 'filePath', 'path', 'pattern', 'query', 'url', 'description']) {
    if (typeof fields[key] === 'string') return fields[key].slice(0, 300);
  }
  return undefined;
}

async function runJsonAgent(
  agent: AgentConfig,
  turn: Turn,
  reply: Reply,
  args: string[],
  onRecord: (record: any) => void,
): Promise<string> {
  const lines = jsonLines(onRecord);
  const command = agent.command ?? agent.type;
  const { code, stderr } = await runProcess({
    command,
    args,
    cwd: agent.cwd,
    stdin: turn.text,
    signal: turn.signal,
    onOutput: lines.push,
  });
  lines.end();
  if (reply.error) throw new Error(reply.error);
  if (code !== 0) throw new Error(stderr || `${command} exited with code ${code}.`);
  if (!reply.text) throw new Error(`${command} finished without a reply.${stderr ? `\n${stderr}` : ''}`);
  return reply.text;
}

const claude: Adapter = (agent, turn) => {
  const reply = new Reply(turn);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...(agent.args ?? [])];
  if (turn.session) args.push('--resume', turn.session);
  return runJsonAgent(agent, turn, reply, args, (record) => {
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
      const denied = new Set<string>((record.permission_denials ?? []).map((d: any) => d.tool_name));
      for (const name of denied) reply.tool(`${name} was blocked`, 'Needs permission. See docs/AGENTS.md on this computer.');
    }
  });
};

const codex: Adapter = (agent, turn) => {
  const reply = new Reply(turn);
  const args = ['exec', '--json', '--skip-git-repo-check', ...(agent.args ?? [])];
  if (turn.session) args.push('resume', turn.session);
  args.push('-');
  return runJsonAgent(agent, turn, reply, args, (record) => {
    const item = record.item;
    if (record.type === 'thread.started') turn.onSession(record.thread_id);
    else if (record.type === 'item.completed' && item?.type === 'agent_message') reply.paragraph(item.text);
    else if (record.type === 'item.started' && item?.type === 'command_execution') reply.tool('shell', item.command);
    else if (record.type === 'item.started' && item?.type === 'mcp_tool_call') reply.tool(`${item.server}.${item.tool}`);
    else if (record.type === 'item.completed' && item?.type === 'web_search') reply.tool('web search', item.query);
    else if (record.type === 'item.completed' && item?.type === 'file_change') {
      reply.tool('edit', item.changes?.map((change: any) => change.path).join(', '));
    } else if (record.type === 'turn.failed') reply.error = record.error?.message ?? 'Codex failed.';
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
  let output = (text: string) => reply.append(text);
  let end = () => {};
  if (agent.output === 'jsonl') {
    const lines = jsonLines((record) => {
      if (record.type === 'text') reply.append(String(record.text ?? ''));
      else if (record.type === 'tool') reply.tool(String(record.name ?? 'tool'), record.detail);
      else if (record.type === 'error') reply.error = String(record.message ?? 'The agent failed.');
    });
    output = lines.push;
    end = lines.end;
  }
  const { code, stderr } = await runProcess({
    command: agent.command,
    args: agent.args ?? [],
    cwd: agent.cwd,
    stdin: turn.text,
    signal: turn.signal,
    env: { P2A_CONVERSATION_ID: session, P2A_NEW_CONVERSATION: turn.session ? '0' : '1' },
    onOutput: output,
  });
  end();
  if (reply.error) throw new Error(reply.error);
  if (code !== 0) throw new Error(stderr || `${agent.command} exited with code ${code}.`);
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
