/** Runs an agent CLI as a child process and streams its stdout. */
import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { isWindows, killOnWindows, windowsCommandLine } from '../windows.ts';

const running = new Set<ChildProcess>();

/** How to start a program on this computer. */
export const commandLine = (command: string, args: string[]) => (isWindows ? windowsCommandLine(command, args) : { command, args });

function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (isWindows) {
    if (child.pid && child.exitCode === null) killOnWindows(child.pid);
    return;
  }
  try {
    // Children lead their own process group, so this reaches the tools they started.
    process.kill(-child.pid!, signal);
  } catch {
    // Already gone.
  }
}

export function killAllChildren(): void {
  for (const child of running) killTree(child, 'SIGTERM');
}

/** Agents must not see the bridge's credentials, or think they run inside another agent. */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  for (const name of ['BLOCKS_API_KEY', 'P2A_HOME', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) delete env[name];
  return env;
}

export interface AgentInput {
  write: (text: string) => void;
  end: () => void;
}

export interface RunOptions {
  command: string;
  args: string[];
  cwd: string;
  /** Written to the agent's input, which is then closed. Use `onStart` instead to keep it open. */
  stdin?: string;
  onStart?: (input: AgentInput) => void;
  signal: AbortSignal;
  env?: Record<string, string>;
  onOutput: (text: string) => void;
}

/** Resolves with the exit code and the end of stderr. Rejects if the command cannot start or is aborted. */
export function runProcess(options: RunOptions): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted();
    const { command, args } = commandLine(options.command, options.args);
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: childEnv(options.env),
      detached: !isWindows, // on Windows, this would open a window
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    running.add(child);

    let killTimer: NodeJS.Timeout | undefined;
    const abort = () => {
      killTree(child, 'SIGTERM');
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), 5000);
    };
    options.signal.addEventListener('abort', abort, { once: true });

    let failure: unknown;
    let stderr = '';
    const decoder = new StringDecoder('utf8');
    child.stdout.on('data', (data: Buffer) => {
      try {
        options.onOutput(decoder.write(data));
      } catch (error) {
        failure ??= error;
        abort();
      }
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr = (stderr + data.toString('utf8')).slice(-2000);
    });
    // The agent may exit without reading its input; the exit code tells the story.
    child.stdin.on('error', () => {});
    if (options.onStart) {
      options.onStart({ write: (text) => void child.stdin.write(text), end: () => void child.stdin.end() });
    } else {
      child.stdin.end(options.stdin);
    }

    const settle = (finish: () => void) => {
      running.delete(child);
      clearTimeout(killTimer);
      options.signal.removeEventListener('abort', abort);
      finish();
    };
    child.on('error', (error: NodeJS.ErrnoException) => {
      const missing = error.code === 'ENOENT';
      settle(() =>
        reject(missing ? new Error(`Could not run "${options.command}" in ${options.cwd}. Is it installed?`) : error),
      );
    });
    child.on('close', (code) =>
      settle(() => {
        if (options.signal.aborted) reject(options.signal.reason);
        else if (failure) reject(failure);
        else resolve({ code, stderr: stderr.trim() });
      }),
    );
  });
}

/** Splits output into JSON records, one per LF. Lines that are not JSON objects are ignored. */
export function jsonLines(onRecord: (record: any) => void): { push: (text: string) => void; end: () => void } {
  let buffer = '';
  const parse = (line: string) => {
    if (!line.trimStart().startsWith('{')) return;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    onRecord(record);
  };
  return {
    push(text) {
      const lines = (buffer + text).split('\n');
      buffer = lines.pop()!;
      lines.forEach(parse);
    },
    end() {
      parse(buffer);
      buffer = '';
    },
  };
}
