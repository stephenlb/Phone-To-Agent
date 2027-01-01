/**
 * Finds sessions that were started on this computer, so that the phone can follow and continue them.
 * Claude and Codex only. Their session files are internal formats, so anything unknown is skipped.
 */
import { execFile } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, sep } from 'node:path';
import type { HistoryItem, SessionInfo, SessionState } from '@phone-to-agent/protocol';
import { withoutPaths } from '../attachments.ts';
import { type AgentConfig, describeInput } from './index.ts';
import { isLinked, sendToLinked, stopLinked } from '../claude-link.ts';
import { codexDir, listLoaded, sendToCodex, stopCodex } from '../codex-link.ts';
import { commandLine } from './process.ts';
import { isWindows } from '../windows.ts';
import { findPane, listPanes, type Pane } from './panes.ts';

const MAX_CLOSED = 20;
const MAX_AGE_MS = 14 * 24 * 60 * 60_000;
const PREVIEW_BYTES = 128 * 1024;
const HISTORY_BYTES = 2 * 1024 * 1024;
const MAX_HISTORY_CHARS = 40_000;
const MAX_TOOLS = 15;
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface SessionFile {
  id: string;
  path: string;
  updatedAt: number;
  size: number;
}

export interface Session extends SessionFile {
  /** Folder the session was started in. */
  cwd: string;
  title: string;
  state: SessionState;
  /** If it takes messages itself. Works in any terminal. */
  link?: Link;
  /** Otherwise: where it is open in tmux, to type there. */
  pane?: Pane;
}

interface Link {
  send(text: string): Promise<void>;
  stop(): Promise<void>;
}

interface Running {
  state: SessionState;
  pid?: number;
  link?: Link;
}

interface Description {
  cwd?: string;
  title?: string;
}

/** How to find and read the sessions of one kind of agent. */
interface Source {
  /** All sessions, or only the one with this id, which is faster. */
  files(id?: string): SessionFile[];
  /** Sessions that a program on this computer has open now. */
  running(agent: AgentConfig): Promise<Map<string, Running>>;
  describe(file: SessionFile): Description;
  /** Changes when something other than the file of the session may change its description. */
  version?(): string;
  read(records: any[]): HistoryItem[];
}

// ------------------------------------------------------------------- files

const listDir = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

function toFile(path: string, id: string): SessionFile[] {
  try {
    if (!SESSION_ID.test(id)) return [];
    const { mtimeMs, size } = statSync(path);
    return [{ id, path, updatedAt: Math.round(mtimeMs), size }];
  } catch {
    return []; // deleted in the meantime
  }
}

/** Parses the JSON lines at the start or end of a file. Skips lines that are cut off or damaged. */
function readRecords(path: string, bytes: number, from: 'start' | 'end'): any[] {
  const file = openSync(path, 'r');
  try {
    const { size } = fstatSync(file);
    const buffer = Buffer.alloc(Math.min(size, bytes));
    readSync(file, buffer, 0, buffer.length, from === 'start' ? 0 : size - buffer.length);
    return buffer.toString('utf8').split('\n').flatMap((line) => {
      try {
        const record = JSON.parse(line);
        return record && typeof record === 'object' ? [record] : [];
      } catch {
        return [];
      }
    });
  } finally {
    closeSync(file);
  }
}

function run(command: string, args: string[]): Promise<string> {
  // A failure means that the program is missing or too old, so nothing is known to be running.
  return new Promise((resolve) => {
    const line = commandLine(command, args);
    execFile(line.command, line.args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (_, stdout) => resolve(stdout));
  });
}

// ----------------------------------------------------------------- history

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((part) => typeof part?.text === 'string').map((part) => part.text).join('\n\n')
      : '';

/** Merges everything an agent says and does between two user messages. */
class History {
  readonly items: HistoryItem[] = [];

  user(content: unknown): void {
    // Codex puts tags around pictures.
    const text = withoutPaths(textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>|<\/?image\b[^>]*>/g, ''));
    // Agents also store their own notes as user messages. Those start with a tag or a fixed heading.
    if (text && !/^<[a-z_-]+[ >]|^# AGENTS\.md/i.test(text)) this.items.push({ role: 'user', text, tools: [] });
  }

  agent(text: string): void {
    if (!text.trim()) return;
    const item = this.current();
    item.text += (item.text ? '\n\n' : '') + text.trim();
  }

  tool(name: string, input: unknown): void {
    this.current().tools.push({ name, detail: describeInput(input) });
  }

  private current(): HistoryItem {
    const last = this.items.at(-1);
    if (last?.role === 'agent') return last;
    const item: HistoryItem = { role: 'agent', text: '', tools: [] };
    this.items.push(item);
    return item;
  }
}

/** The first records, up to one that `isEnough`. Pictures in the first message can push it far back. */
function readStart(path: string, isEnough: (records: any[]) => boolean): any[] {
  const start = readRecords(path, PREVIEW_BYTES, 'start');
  return isEnough(start) || statSync(path).size <= PREVIEW_BYTES ? start : readRecords(path, HISTORY_BYTES, 'start');
}

/** Keeps the latest messages that fit. */
function limit(items: HistoryItem[]): HistoryItem[] {
  const kept: HistoryItem[] = [];
  let space = MAX_HISTORY_CHARS;
  for (const item of items.toReversed()) {
    const tools = item.tools.slice(-MAX_TOOLS);
    const text = item.text.length > space ? `…${item.text.slice(-space)}` : item.text;
    kept.unshift({ ...item, text, tools });
    space -= text.length + tools.reduce((sum, tool) => sum + tool.name.length + (tool.detail?.length ?? 0), 0);
    if (space <= 0) break;
  }
  return kept;
}

// ------------------------------------------------------------------ claude

const claudeDir = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');

const claude: Source = {
  files: (id) =>
    listDir(claudeDir()).flatMap((project) =>
      listDir(join(claudeDir(), project))
        .filter((name) => (id === undefined ? name.endsWith('.jsonl') : name === `${id}.jsonl`))
        .flatMap((name) => toFile(join(claudeDir(), project, name), basename(name, '.jsonl'))),
    ),
  running: async (agent) => {
    try {
      const sessions: any[] = JSON.parse(await run(agent.command ?? 'claude', ['agents', '--json']));
      const states: Record<string, SessionState> = { busy: 'working', waiting: 'waiting' };
      return new Map(
        sessions.map(({ sessionId: id, status, pid }) => {
          const link = isLinked(id) ? { send: (text: string) => sendToLinked(id, text), stop: () => stopLinked(id) } : undefined;
          return [id, { state: states[status] ?? 'open', pid, link }];
        }),
      );
    } catch {
      return new Map();
    }
  },
  describe: ({ path }) => {
    const start = readStart(path, (records) => records.some((record) => record.cwd));
    const end = readRecords(path, PREVIEW_BYTES, 'end');
    const title = end.findLast((record) => record.type === 'ai-title')?.aiTitle;
    const prompt = end.findLast((record) => record.type === 'last-prompt')?.lastPrompt;
    return { cwd: start.find((record) => record.cwd)?.cwd, title: title ?? prompt ?? claude.read(start)[0]?.text };
  },
  read: (records) => {
    const history = new History();
    for (const record of records) {
      if (record.isSidechain || record.isMeta || record.isCompactSummary) continue;
      const content = record.message?.content;
      if (record.type === 'user') history.user(content);
      if (record.type !== 'assistant' || !Array.isArray(content)) continue;
      for (const block of content) {
        if (block.type === 'text') history.agent(block.text);
        else if (block.type === 'tool_use') history.tool(block.name, block.input);
      }
    }
    return history.items;
  },
};

// ------------------------------------------------------------------- codex

/** Where Codex keeps the names of its sessions. */
const codexIndex = () => join(codexDir(), 'session_index.jsonl');

const codex: Source = {
  files: (id) => {
    const root = join(codexDir(), 'sessions');
    if (!existsSync(root)) return [];
    return readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith(`${id ?? ''}.jsonl`))
      .flatMap((name) => toFile(join(root, name), basename(name, '.jsonl').slice(-36)));
  },
  // The server of Codex knows its sessions. Without it, each Codex keeps the files of its open sessions open.
  running: async () => {
    const found = new Map<string, Running>();
    if (isWindows) return found; // it cannot tell which files are open
    const [loaded, files] = await Promise.all([listLoaded(), run('lsof', ['-w', '-c', 'codex', '-Fpn'])]);
    let pid: number | undefined;
    for (const line of files.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      if (!line.startsWith('n') || !line.endsWith('.jsonl')) continue;
      const id = basename(line, '.jsonl').slice(-36);
      if (!loaded.has(id)) found.set(id, { state: isCodexWorking(id) ? 'working' : 'open', pid });
    }
    for (const [id, { state, takesMessages }] of loaded) {
      const link = takesMessages ? { send: (text: string) => sendToCodex(id, text), stop: () => stopCodex(id) } : undefined;
      found.set(id, { state, link });
    }
    return found;
  },
  describe: ({ id, path }) => {
    const start = readStart(path, (records) => codex.read(records).some((item) => item.role === 'user'));
    const index = codexIndex();
    const name = existsSync(index) && readRecords(index, HISTORY_BYTES, 'end').findLast((record) => record.id === id)?.thread_name;
    const { cwd } = start.find((record) => record.type === 'session_meta')?.payload ?? {};
    return { cwd, title: name || codex.read(start).find((item) => item.role === 'user')?.text };
  },
  version: () => {
    const info = statSync(codexIndex(), { throwIfNoEntry: false });
    return info ? `${info.mtimeMs} ${info.size}` : '';
  },
  read: (records) => {
    const history = new History();
    for (const { type, payload } of records) {
      if (type !== 'response_item' || !payload) continue;
      if (payload.type === 'message' && payload.role === 'user') history.user(payload.content);
      else if (payload.type === 'message' && payload.role === 'assistant') history.agent(textOf(payload.content));
      else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        history.tool(String(payload.name), parseArguments(payload.arguments ?? payload.input));
      }
    }
    return history.items;
  },
};

function isCodexWorking(id: string): boolean {
  const file = codex.files(id).find((candidate) => candidate.id === id);
  if (!file) return false;
  const last = readRecords(file.path, PREVIEW_BYTES, 'end').findLast((record) => /^(task_|turn_)/.test(record.payload?.type));
  return last?.payload.type === 'task_started';
}

function parseArguments(value: unknown): unknown {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return value;
  }
}

// --------------------------------------------------------------------- api

const sources: Partial<Record<AgentConfig['type'], Source>> = { claude, codex };

const MAX_DESCRIPTIONS = 500;
const descriptions = new Map<string, { version: string; description: Description }>();

/** Describing a session reads and parses a lot, and most of them have not changed since the last time. */
function describe(source: Source, file: SessionFile): Description {
  const version = `${file.updatedAt} ${file.size} ${source.version?.() ?? ''}`;
  const known = descriptions.get(file.path);
  if (known?.version === version) return known.description;
  const description = source.describe(file);
  if (descriptions.size >= MAX_DESCRIPTIONS) descriptions.clear();
  descriptions.set(file.path, { version, description });
  return description;
}

/** The agent whose folder is closest to the session's, or the first of its type. */
function bestAgent(agents: AgentConfig[], cwd: string): AgentConfig {
  const contains = (agent: AgentConfig) => cwd === agent.cwd || cwd.startsWith(agent.cwd.endsWith(sep) ? agent.cwd : agent.cwd + sep);
  return agents.filter(contains).sort((a, b) => b.cwd.length - a.cwd.length)[0] ?? agents[0]!;
}

const shorten = (path: string) => (path === homedir() || path.startsWith(homedir() + sep) ? `~${path.slice(homedir().length)}` : path);

/** Sessions that are open now, and recent ones. `own` lists sessions that the phone already has as chats. */
export async function listSessions(agents: AgentConfig[], own: ReadonlySet<string>): Promise<SessionInfo[]> {
  const types = [...new Set(agents.map((agent) => agent.type))];
  const allPanes = listPanes();
  const found = await Promise.all(
    types.map(async (type): Promise<SessionInfo[]> => {
      const source = sources[type];
      if (!source) return [];
      const candidates = agents.filter((agent) => agent.type === type);
      const [running, panes] = await Promise.all([source.running(candidates[0]!), allPanes]);
      const files = source.files().sort((a, b) => b.updatedAt - a.updatedAt);
      const open = files.filter((file) => running.has(file.id));
      const closed = files.filter((file) => !running.has(file.id) && !own.has(file.id) && Date.now() - file.updatedAt < MAX_AGE_MS);
      const shown = [...open, ...closed.slice(0, MAX_CLOSED)].map(async (file): Promise<SessionInfo[]> => {
        const { cwd, title } = describe(source, file);
        if (!cwd || !title) return []; // nothing was said yet
        const { state, pid, link }: Running = running.get(file.id) ?? { state: 'closed' };
        const agentId = bestAgent(candidates, cwd).id;
        const canType = link !== undefined || (pid !== undefined && (await findPane(pid, panes)) !== undefined);
        return [{ id: file.id, agentId, title: withoutPaths(title).replace(/\s+/g, ' ').slice(0, 200), folder: shorten(cwd), state, canType, updatedAt: file.updatedAt }];
      });
      return (await Promise.all(shown)).flat();
    }),
  );
  const order: SessionState[] = ['waiting', 'working', 'open', 'closed'];
  return found.flat().sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || b.updatedAt - a.updatedAt);
}

export async function findSession(agent: AgentConfig, id: string): Promise<Session> {
  const source = sources[agent.type];
  const file = source?.files(id).find((candidate) => candidate.id === id);
  if (!source || !file) throw new Error('This session no longer exists on the computer.');
  const looking = source.running(agent); // meanwhile, the file is read
  looking.catch(() => {}); // in case that fails first
  const { cwd, title = '' } = describe(source, file);
  if (!cwd || !existsSync(cwd)) throw new Error('The folder of this session no longer exists on the computer.');
  const { state, pid, link }: Running = (await looking).get(id) ?? { state: 'closed' };
  const pane = link || pid === undefined ? undefined : await findPane(pid);
  return { ...file, cwd: realpathSync(cwd), title: withoutPaths(title).replace(/\s+/g, ' '), state, link, pane };
}

/** Whether the file of a session was written since. Much faster than finding the session again. */
export const hasNews = ({ path, updatedAt }: Session): boolean => {
  const info = statSync(path, { throwIfNoEntry: false });
  return !info || Math.round(info.mtimeMs) !== updatedAt;
};

/** The latest messages of a session. */
export function readHistory(agent: AgentConfig, session: Session): HistoryItem[] {
  return limit(sources[agent.type]!.read(readRecords(session.path, HISTORY_BYTES, 'end')));
}
