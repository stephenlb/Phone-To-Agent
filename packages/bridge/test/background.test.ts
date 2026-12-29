import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { launchdPlist, systemdUnit } from '../src/background.ts';
import { claimInstance, readStatus } from '../src/instance.ts';

const root = mkdtempSync(join(tmpdir(), 'p2a-bg-'));
after(() => rmSync(root, { recursive: true, force: true }));
const service = { command: ['/n/node', '/a & b/<cli>.js', 'start'], path: '/bin:/x y', home: '/h', log: '/h/log' };

test('launchd plist is valid and keeps special characters', { skip: process.platform !== 'darwin' }, () => {
  const file = join(root, 'a.plist');
  writeFileSync(file, launchdPlist(service));
  const plist = JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }).stdout);
  assert.deepEqual(plist.ProgramArguments, ['/usr/bin/caffeinate', '-s', ...service.command]);
  assert.equal(plist.EnvironmentVariables.PATH, service.path);
});

test('systemd unit quotes arguments', () => {
  const unit = systemdUnit({ ...service, command: ['/n/node', '/50% $x "q"'] });
  assert.ok(unit.includes(String.raw`ExecStart="/n/node" "/50%% $$x \"q\""`), unit);
  assert.ok(unit.includes('Environment="PATH=/bin:/x y"'));
});

test('only one bridge runs at a time, and a crash leaves no lock', async () => {
  assert.equal(await readStatus(root), undefined);
  const first = await claimInstance(root);
  assert.equal(await readStatus(root), 'starting');
  first!.setStatus('online');
  assert.equal(await readStatus(root), 'online');
  assert.equal(await claimInstance(root), undefined);
  first!.release();
  writeFileSync(join(root, 'bridge.sock'), ''); // stale file
  const second = await claimInstance(root);
  assert.ok(second);
  second.release();
});
