/** Finds the tmux pane in which a program runs, and types into it. */
import { execFile, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isWindows } from '../windows.ts';
import { childEnv } from './process.ts';

export interface Pane {
  socket: string;
  id: string;
}

/** For looking around, which happens often. Live replies to other chats go on in the meantime. */
function look(command: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(command, args, { encoding: 'utf8', env: childEnv(), timeout: 3000 }, (error, stdout) => resolve(error ? undefined : stdout));
  });
}

/** For typing. Nothing else may come between the steps, because they share a buffer. */
function run(command: string, args: string[], input?: string): string | undefined {
  const { status, stdout } = spawnSync(command, args, { encoding: 'utf8', input, env: childEnv(), timeout: 3000 });
  return status === 0 ? stdout : undefined;
}

function sockets(): string[] {
  if (isWindows) return []; // no tmux there
  const dir = join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid!()}`);
  try {
    return readdirSync(dir).map((name) => join(dir, name));
  } catch {
    return []; // tmux is not in use
  }
}

/** tmux leaves the sockets of servers that have ended. Starting tmux for each of those would take long. */
function isAlive(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const finish = (alive: boolean) => {
      socket.destroy();
      resolve(alive);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.on('connect', () => finish(true));
    socket.on('error', () => finish(false));
  });
}

/** Panes by terminal, e.g. "ttys003". */
export async function listPanes(): Promise<Map<string, Pane>> {
  const panes = new Map<string, Pane>();
  const lists = await Promise.all(
    sockets().map(async (socket) => {
      const list = (await isAlive(socket)) && (await look('tmux', ['-S', socket, 'list-panes', '-a', '-F', '#{pane_tty} #{pane_id}']));
      return { socket, list: list || '' };
    }),
  );
  for (const { socket, list } of lists) {
    for (const line of list.split('\n').filter(Boolean)) {
      const [tty, id] = line.split(' ') as [string, string];
      panes.set(tty.replace('/dev/', ''), { socket, id });
    }
  }
  return panes;
}

/** Undefined if the program is not in tmux, or is suspended: then the text would go to the shell. */
export async function findPane(pid: number, known?: Map<string, Pane>): Promise<Pane | undefined> {
  const panes = known ?? (await listPanes());
  if (panes.size === 0) return undefined;
  const [state, tty] = ((await look('ps', ['-o', 'stat=,tty=', '-p', String(pid)])) ?? '').trim().split(/\s+/);
  return state?.includes('+') && tty ? panes.get(tty) : undefined;
}

const tmux = (pane: Pane, args: string[], input?: string) => {
  if (run('tmux', ['-S', pane.socket, ...args], input) === undefined) throw new Error('The terminal is no longer there.');
};

/** Leaves the scroll mode of tmux, in which keys mean something else. */
const leaveScrollMode = (pane: Pane) => run('tmux', ['-S', pane.socket, 'send-keys', '-t', pane.id, '-X', 'cancel']);

export async function typeInto(pane: Pane, text: string): Promise<void> {
  leaveScrollMode(pane);
  // At the start, "!" would run the text as a shell command without asking anyone.
  const safe = text.startsWith('!') ? ` ${text}` : text;
  const buffer = `p2a-${process.pid}`;
  // Bracketed paste keeps line breaks from submitting the message early.
  tmux(pane, ['load-buffer', '-b', buffer, '-'], safe);
  tmux(pane, ['paste-buffer', '-p', '-d', '-b', buffer, '-t', pane.id]);
  await sleep(300);
  tmux(pane, ['send-keys', '-t', pane.id, 'Enter']);
}

export function pressEscape(pane: Pane): void {
  leaveScrollMode(pane);
  tmux(pane, ['send-keys', '-t', pane.id, 'Escape']);
}
