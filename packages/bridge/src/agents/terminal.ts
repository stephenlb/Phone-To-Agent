/**
 * Drives agents that only have a full-screen terminal UI (Freebuff) through tmux.
 *
 * The reply is read off the screen once it stops changing, so it is best-effort:
 * there is no live text, and some UI decoration can end up in the reply.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentConfig, Turn } from './index.ts';
import { isWindows } from '../windows.ts';
import { childEnv } from './process.ts';

// A private tmux server, so the user's own sessions are never touched.
const SOCKET = `p2a-${process.pid}`;
const POLL_MS = 500;

let started = false;

function tmux(args: string[], input?: string): string {
  const result = spawnSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8', input, env: childEnv() });
  if (result.error) throw new Error('Freebuff needs tmux. Install it, e.g. with: brew install tmux');
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'tmux failed.');
  return result.stdout;
}

export function stopTerminalAgents(): void {
  if (started) spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
}

const capture = (session: string) =>
  tmux(['capture-pane', '-p', '-J', '-t', session]).split('\n').map((line) => line.trimEnd());

/** Waits until the screen has not changed for `idleMs`. */
async function settle(session: string, idleMs: number, signal: AbortSignal): Promise<string[]> {
  let screen = capture(session);
  let changedAt = Date.now();
  while (Date.now() - changedAt < idleMs) {
    await sleep(POLL_MS, undefined, { signal });
    const next = capture(session);
    if (next.join('\n') !== screen.join('\n')) {
      screen = next;
      changedAt = Date.now();
    }
  }
  return screen;
}

/** Text that appeared below the user's message and above the unchanged input area. */
export function extractReply(before: string[], after: string[], prompt: string): string {
  let end = after.length;
  for (let i = before.length; end > 0 && i > 0 && after[end - 1] === before[i - 1]; i--) end--;
  const firstLine = prompt.trim().split('\n')[0]!.slice(0, 60);
  const echoed = after.findLastIndex((line, index) => index < end && line.includes(firstLine));
  const known = new Set(before.filter(Boolean));
  const lines = after.slice(echoed + 1, end).filter((line) => !known.has(line));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function runTerminalAgent(agent: AgentConfig, turn: Turn, idleMs = 8000): Promise<string> {
  if (isWindows) throw new Error(`${agent.name} does not work on Windows, because it needs tmux.`);
  let session = turn.session;
  if (!session || spawnSync('tmux', ['-L', SOCKET, 'has-session', '-t', session]).status !== 0) {
    session = `s${randomBytes(6).toString('hex')}`;
    // A very tall screen keeps long replies from scrolling away.
    const size = ['-x', '120', '-y', '500'];
    const command = [agent.command ?? agent.type, ...(agent.args ?? [])];
    tmux(['new-session', '-d', '-s', session, ...size, '-c', agent.cwd, '--', ...command]);
    started = true;
    await settle(session, Math.min(idleMs, 3000), turn.signal);
  }
  turn.onSession(session);

  const before = capture(session);
  // Bracketed paste keeps line breaks from submitting the message early.
  tmux(['load-buffer', '-b', session, '-'], turn.text);
  tmux(['paste-buffer', '-p', '-d', '-b', session, '-t', session]);
  await sleep(300);
  tmux(['send-keys', '-t', session, 'Enter']);
  try {
    const reply = extractReply(before, await settle(session, idleMs, turn.signal), turn.text);
    if (!reply) throw new Error(`${agent.name} did not show a reply. Check that it is logged in on the computer.`);
    turn.onEvent({ type: 'delta', text: reply });
    return reply;
  } catch (error) {
    if (turn.signal.aborted) tmux(['send-keys', '-t', session, 'Escape']);
    throw error;
  }
}
