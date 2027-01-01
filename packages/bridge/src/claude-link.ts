/**
 * Connects Claude sessions that are open in any terminal, also over SSH, to the phone. Claude Code loads
 * the plugin below by itself, because it is in the folder of the skill. It runs inside each session, waits
 * for messages in a folder, and enters them as if they were typed.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const PICKUP_MS = 4000;

const linkDir = () => join(process.env.P2A_HOME ?? join(homedir(), '.phone-to-agent'), 'sessions');
const SESSION_ID = /^[0-9a-f-]{36}$/i;

/**
 * Files in the folder: "<session>.open" says that the plugin runs in that session, and
 * "<session>.json" is a message for it.
 */
export const linkPlugin = (dir = linkDir()): Record<string, string> => ({
  '.claude-plugin/plugin.json': JSON.stringify(
    { name: 'phone-to-agent', version: '0.1.0', description: 'Lets your phone write into this session, through Phone to Agent.' },
    null,
    2,
  ),
  'hooks/hooks.json': JSON.stringify({ modules: ['./link.js'] }, null, 2),
  'hooks/link.js': `// Written by Phone to Agent. Enters messages from your paired phone into this session.
const DIR = ${JSON.stringify(dir)};

let turnId;
let linked;

async function check($) {
  // Changes with /clear and /resume.
  const id = await $.session.id();
  if (id !== linked) {
    if (linked) await $.fs.remove(DIR + '/' + linked + '.open').catch(() => {});
    linked = id;
    await $.fs.write(DIR + '/' + id + '.open', '');
  }
  const file = DIR + '/' + id + '.json';
  if (!(await $.fs.exists(file))) return;
  const message = JSON.parse(await $.fs.read(file));
  await $.fs.remove(file); // tells the sender that it arrived
  if (message.until < (await $.clock.now())) return;
  if (message.stop) {
    if (turnId) await $.turn.abort({ turnId });
  } else void $.prompt.submit({ text: message.text, asUser: true });
}

export const register = (on) => {
  on('session.start', async ($, e, next) => {
    // Not in sessions without a terminal, such as the ones that the phone starts.
    if (e.isInteractive) {
      let isBusy = false;
      $.clock.every(500, async () => {
        if (isBusy) return;
        isBusy = true;
        try {
          await check($);
        } catch {
          // Tried again at the next tick.
        }
        isBusy = false;
      });
    }
    return next(e);
  });
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) turnId = e.turnId;
    return next(e);
  });
  on('turn.complete', ($, e, next) => {
    if (e.agentId === undefined) turnId = undefined;
    return next(e);
  });
  on('session.end', async ($, e, next) => {
    await $.fs.remove(DIR + '/' + e.sessionId + '.open').catch(() => {});
    return next(e);
  });
};
`,
});

/** Whether messages can be sent into the session. Only says something about sessions that are open. */
export const isLinked = (session: string) => SESSION_ID.test(session) && existsSync(join(linkDir(), `${session}.open`));

async function send(session: string, message: { text: string } | { stop: true }): Promise<void> {
  const file = join(linkDir(), `${session}.json`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  mkdirSync(linkDir(), { recursive: true, mode: 0o700 });
  writeFileSync(temporary, JSON.stringify({ ...message, until: Date.now() + PICKUP_MS }), { mode: 0o600 });
  renameSync(temporary, file);
  for (let waited = 0; waited < PICKUP_MS; waited += 100) {
    await sleep(100);
    if (!existsSync(file)) return;
  }
  // It must not arrive much later, as a surprise.
  rmSync(file, { force: true });
  rmSync(join(linkDir(), `${session}.open`), { force: true });
  throw new Error('The session on the computer did not take the message. Please send it again.');
}

export const sendToLinked = (session: string, text: string) => send(session, { text });
export const stopLinked = (session: string) => send(session, { stop: true });
