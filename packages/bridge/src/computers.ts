/**
 * Sets up another computer over SSH. It uses the Blocks account of this one, and this computer
 * passes its pairing codes to the phones that are paired here, in encrypted replies.
 */
import { spawn } from 'node:child_process';
import { WEB_APP } from '@phone-to-agent/protocol';

/** What this computer sends to the other one, through SSH. */
export interface JoinRequest {
  apiKey: string;
  phones: number;
  computerName?: string;
}

/** The answer. */
export interface JoinResult {
  computerName: string;
  /** One per phone. */
  codes: string[];
  agents: string[];
}

/** Marks the line with the answer, among what the installation prints. */
export const JOIN_RESULT = 'phone-to-agent-joined:';

/** Codes and keys must not get into the output, because coding agents read it. */
export const redact = (text: string) => text.replace(/bk_\w+/g, 'bk_***').replace(/p2a1:[\w-]+/g, 'p2a1:***');

export function sshCommand(destination: string, isAttended: boolean, site: string): string[] {
  // A leading "-" would be an option.
  if (!/^[\w[][\w.@:/[\]%+-]*$/.test(destination)) throw new Error(`"${destination}" is not an SSH address. Use, for example: user@server`);
  if (!/^https?:\/\/[\w.:/-]+$/.test(site)) throw new Error('P2A_SITE is not a web address.');
  const script = [
    'command -v curl >/dev/null || { echo "curl is missing on that computer. Install it there first." >&2; exit 1; }',
    `P2A_SITE=${site}; export P2A_SITE; script=$(curl -fsSL "$P2A_SITE/install.sh") || exit 1`,
    'exec sh -c "$script" install.sh join',
  ].join('\n');
  // Without a user there is nobody to answer questions from ssh.
  const options = ['-T', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', ...(isAttended ? [] : ['-o', 'BatchMode=yes'])];
  // The login shell there may be any shell; single quotes work the same in all common ones.
  return ['ssh', ...options, destination, `sh -c '${script}'`];
}

/** Installs on the other computer, and resolves with the pairing codes for the phones. */
export function joinOverSsh(destination: string, isAttended: boolean, request: JoinRequest): Promise<JoinResult> {
  const site = (process.env.P2A_SITE ?? WEB_APP).replace(/\/$/, '');
  const [command, ...args] = sshCommand(destination, isAttended, site) as [string, ...string[]];
  return new Promise((resolve, reject) => {
    const ssh = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: !isAttended });
    let result: JoinResult | undefined;
    let rest = '';
    const show = (line: string) => line.trim() && console.log(`  ${redact(line.trimEnd())}`);
    const read = (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith(JOIN_RESULT)) result = JSON.parse(line.slice(JOIN_RESULT.length)) as JoinResult;
        else show(line);
      }
    };
    let problems = '';
    ssh.stdout.setEncoding('utf8').on('data', read);
    ssh.stderr.setEncoding('utf8').on('data', (text: string) => {
      problems += text;
      text.split('\n').forEach(show);
    });
    ssh.stdin.on('error', () => {}); // ssh ended early; its exit code says so
    ssh.stdin.end(`${JSON.stringify(request)}\n`);
    ssh.on('error', (error) => reject(new Error(`Could not start ssh: ${error.message}`)));
    ssh.on('close', (code) => {
      if (code === 0 && result) return resolve(result);
      if (code !== 255) return reject(new Error(`It was not set up on ${destination}. See above for the reason.`));
      const isUnknown = /host key verification failed/i.test(problems);
      const advice = isUnknown
        ? 'This computer does not know that server yet. The user has to run this once in a terminal of their own, and confirm it'
        : /permission denied/i.test(problems)
          ? 'It needs a login without a password. Either set up an SSH key, or the user runs "add-computer" in a terminal of their own. To check the login'
          : 'Check that this works in a terminal';
      reject(new Error(`Could not connect to ${destination}. ${advice}:\n\n  ssh ${destination}`));
    });
  });
}
