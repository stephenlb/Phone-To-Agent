import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { findAgents } from '../src/agents/detect.ts';
import { findPane, listPanes, pressEscape, typeInto } from '../src/agents/panes.ts';
import { parseOrganizations } from '../src/blocks.ts';
import { redact, sshCommand } from '../src/computers.ts';
import { chooseInBrowser, qrSvg, servePairingPage } from '../src/pairing-page.ts';
import { installSkill, removeSkill } from '../src/skill.ts';
import { Store } from '../src/store.ts';
import { isWindows } from '../src/windows.ts';

const root = mkdtempSync(join(tmpdir(), 'p2a-setup-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('installed agents are found once, and stay away after the user removed them', () => {
  const path = process.env.PATH;
  try {
    process.env.PATH = root;
    const store = new Store(mkdtempSync(join(root, 'home-')));
    const types = () => store.readConfig().agents.map((agent) => agent.type);
    store.writeConfig({ agentName: 'a', apiKey: 'k', computerName: 'c', agents: [], removed: ['codex'] });
    const program = (name: string) => join(root, isWindows ? `${name}.exe` : name);
    for (const name of ['claude', 'codex']) writeFileSync(program(name), '', { mode: 0o755 });
    writeFileSync(join(root, 'pi'), ''); // not a program
    findAgents(store);
    findAgents(store);
    assert.deepEqual(types(), ['claude']);
    if (isWindows) writeFileSync(program('pi'), '');
    else chmodSync(program('pi'), 0o755);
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

// The stand-in for the browser is a shell script.
test('the organization question of the Blocks CLI is understood, and answered on a page', { skip: isWindows }, async () => {
  const question = `  You belong to multiple organizations. Select one:
    [1] Ann (Home) (019db27b-7cb8-79c0-9b2b-de46f50cd58e)
    [2] <Acme> (019dcc83-2022-74d4-a355-fc9438596e32)
  Enter number: `;
  assert.equal(parseOrganizations(question.slice(0, -20)), undefined);
  assert.deepEqual(parseOrganizations(question), [{ number: '1', name: 'Ann (Home)' }, { number: '2', name: '<Acme>' }]);

  const path = process.env.PATH;
  const bin = mkdtempSync(join(root, 'bin-'));
  for (const name of ['open', 'xdg-open']) writeFileSync(join(bin, name), `#!/bin/sh\nprintf %s "$1" > ${bin}/url\n`, { mode: 0o755 });
  try {
    process.env.PATH = `${bin}:${path}`;
    const chosen = chooseInBrowser('Which?', ['Ann', '<Acme>'], new AbortController().signal);
    let url = '';
    for (let i = 0; i < 100 && !url; i++) {
      await sleep(20);
      if (existsSync(join(bin, 'url'))) url = readFileSync(join(bin, 'url'), 'utf8');
    }
    assert.ok(!(await (await fetch(url)).text()).includes('<Acme>'));
    assert.equal((await fetch(new URL('/', url))).status, 404);
    const post = (choice: string) => fetch(url, { method: 'POST', body: new URLSearchParams({ choice }) });
    assert.equal((await post('7')).status, 400);
    assert.equal((await post('1')).status, 200);
    assert.equal(await chosen, 1);
    const ended = new AbortController();
    const waiting = chooseInBrowser('Which?', ['a'], ended.signal);
    setTimeout(() => ended.abort(), 100);
    await assert.rejects(waiting, /ended/);
  } finally {
    process.env.PATH = path;
  }
});

test('SSH addresses cannot carry options or commands, and secrets stay out of the output', () => {
  for (const good of ['web', 'me@10.0.0.2', 'ssh://me@host:2222', 'me@[::1]']) assert.ok(sshCommand(good, false, 'https://x.io/a').includes(good));
  for (const bad of ['-oProxyCommand=x', 'a b', 'a;b', "a'b", '$(x)', '']) assert.throws(() => sshCommand(bad, false, 'https://x.io/a'));
  assert.throws(() => sshCommand('a', false, "https://x.io/'; ls"));
  const command = sshCommand('a', false, 'https://x.io/a').at(-1)!;
  assert.equal(command.split("'").length, 3);
  assert.equal(redact('x bk_abc123 p2a1:ab-c_d y'), 'x bk_*** p2a1:*** y');
});

const hasTmux = spawnSync('tmux', ['-V']).status === 0;

test('typing into a terminal: lines stay together, and never reach the shell', { skip: !hasTmux }, async () => {
  const name = `p2a-test-${process.pid}`;
  const tmux = (...args: string[]) => spawnSync('tmux', ['-L', name, ...args], { encoding: 'utf8' }).stdout;
  const until = async <T>(find: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> => {
    for (let i = 0; i < 100; i++) {
      const found = await find();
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
    await until(async () => !(await findPane(pid, await listPanes())));
    process.kill(pid, 'SIGCONT');
  } finally {
    tmux('kill-server');
  }
});

test('the skill and the Claude plugin are installed for all agents, and removed', () => {
  const names = ['HOME', 'USERPROFILE'] as const;
  const before = names.map((name) => process.env[name]);
  const home = mkdtempSync(join(root, 'skills-'));
  try {
    for (const name of names) process.env[name] = home;
    const claude = join(home, '.claude', 'skills');
    mkdirSync(join(claude, 'phone-to-agent', 'hooks'), { recursive: true }); // from an earlier version
    installSkill();
    const skill = readFileSync(join(home, '.agents', 'skills', 'phone-to-agent', 'SKILL.md'), 'utf8');
    assert.match(skill, /^---\r?\nname: phone-to-agent\r?\ndescription: /);
    assert.deepEqual(readdirSync(join(claude, 'phone-to-agent')), ['SKILL.md']);
    assert.ok(existsSync(join(claude, 'phone-to-agent-link', '.claude-plugin', 'plugin.json')));
    removeSkill();
    assert.deepEqual(readdirSync(claude), []);
  } finally {
    names.forEach((name, index) => {
      if (before[index] === undefined) delete process.env[name];
      else process.env[name] = before[index];
    });
  }
});
