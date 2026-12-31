import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { findAgents } from '../src/agents/detect.ts';
import { findPane, listPanes, pressEscape, typeInto } from '../src/agents/panes.ts';
import { qrSvg, servePairingPage } from '../src/pairing-page.ts';
import { Store } from '../src/store.ts';

const root = mkdtempSync(join(tmpdir(), 'p2a-setup-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('installed agents are found once, and stay away after the user removed them', () => {
  const path = process.env.PATH;
  try {
    process.env.PATH = root;
    const store = new Store(mkdtempSync(join(root, 'home-')));
    const types = () => store.readConfig().agents.map((agent) => agent.type);
    store.writeConfig({ agentName: 'a', apiKey: 'k', computerName: 'c', agents: [], removed: ['codex'] });
    for (const name of ['claude', 'codex', 'pi']) writeFileSync(join(root, name), '');
    for (const name of ['claude', 'codex']) chmodSync(join(root, name), 0o755);
    findAgents(store);
    findAgents(store);
    assert.deepEqual(types(), ['claude']);
    chmodSync(join(root, 'pi'), 0o755);
    findAgents(store);
    assert.deepEqual(types(), ['claude', 'pi']);
  } finally {
    process.env.PATH = path;
  }
});

test('the pairing page is private and shows the outcome', async () => {
  const page = await servePairingPage('https://x/#p2a1:abc', 'p2a1:abc', '<b>Mac</b>', 10);
  const html = await (await fetch(page.url)).text();
  assert.ok(html.includes('p2a1:abc') && html.includes('<svg') && !html.includes('<b>Mac'));
  assert.match(page.url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/);
  assert.equal((await fetch(new URL('/', page.url))).status, 404);
  assert.equal(await (await fetch(`${page.url}/status`)).text(), '');
  const finished = page.finish('Paired with Pixel');
  assert.equal(await (await fetch(`${page.url}/status`)).text(), 'Paired with Pixel');
  await finished;
  await assert.rejects(fetch(page.url));
  assert.match(qrSvg('x'.repeat(300)), /viewBox="-4 -4 69 69"/);
});

const hasTmux = spawnSync('tmux', ['-V']).status === 0;

test('typing into a terminal: lines stay together, and never reach the shell', { skip: !hasTmux }, async () => {
  const name = `p2a-test-${process.pid}`;
  const tmux = (...args: string[]) => spawnSync('tmux', ['-L', name, ...args], { encoding: 'utf8' }).stdout;
  const until = async <T>(find: () => T | undefined | false): Promise<T> => {
    for (let i = 0; i < 100; i++) {
      const found = find();
      if (found) return found;
      await sleep(50);
    }
    return assert.fail(tmux('capture-pane', '-p'));
  };
  // Shows what it receives, with escape sequences visible.
  const reader = `process.stdin.setRawMode(true);console.log('pid='+process.pid+'.');process.stdout.write('\\x1b[?2004h');process.stdin.on('data',(d)=>console.log(JSON.stringify(String(d))))`;
  tmux('new-session', '-d', '-x', '150', '-y', '40', 'sh');
  try {
    tmux('send-keys', `exec 3>&1; set -m; ${process.execPath} -e "${reader.replaceAll('"', '\\"').replaceAll('$', '\\$')}"`, 'Enter');
    const screen = () => tmux('capture-pane', '-p', '-J');
    const pid = Number(await until(() => /pid=(\d+)\./.exec(screen())?.[1]));
    const pane = await until(() => findPane(pid));
    await typeInto(pane, '!ls\nsecond line');
    await until(() => screen().includes(String.raw`"\u001b[200~ !ls`) && /second line\\u001b\[201~/.test(screen()));
    await until(() => screen().includes(String.raw`"\r"`));
    pressEscape(pane);
    await until(() => screen().includes(String.raw`"\u001b"`));
    // Suspended, the shell has the terminal.
    process.kill(pid, 'SIGTSTP');
    await until(() => !findPane(pid, listPanes()));
    process.kill(pid, 'SIGCONT');
  } finally {
    tmux('kill-server');
  }
});
