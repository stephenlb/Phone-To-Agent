import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchdPlist } from '../src/background.ts';
import { askHelper, buildHelper, isHelperSupported } from '../src/screen-helper.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'p2a-helper-')));
const label = `com.stephenlb.phone-to-agent.test${process.pid}`;
const domain = `gui/${process.getuid?.()}`;
const canRun = isHelperSupported() && spawnSync('xcode-select', ['-p']).status === 0 && spawnSync('launchctl', ['print', domain]).status === 0;
after(() => {
  if (canRun) spawnSync('launchctl', ['bootout', `${domain}/${label}`]);
  rmSync(root, { recursive: true, force: true });
});

// Neither asks the user: only "allow" does.
test('the Mac app answers the service only, and not its children', { skip: !canRun }, async () => {
  const app = await buildHelper(root, label);
  assert.equal(await buildHelper(root, label), app);
  const signature = spawnSync('codesign', ['-dv', '--verify', '--strict', app], { encoding: 'utf8' });
  assert.equal(signature.status, 0, signature.stderr);
  assert.match(spawnSync('codesign', ['-dv', app], { encoding: 'utf8' }).stderr, /flags=0x\w+\(adhoc,runtime\)/);
  assert.deepEqual(await askHelper(app, ['capture', '0']), { error: 'not-the-service' });

  const script = join(root, 'service.mjs');
  const out = join(root, 'out.txt');
  writeFileSync(script, `
    import { execFileSync } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    const { askHelper } = await import(${JSON.stringify(join(import.meta.dirname, '../src/screen-helper.ts'))});
    const reply = JSON.stringify(Object.keys(await askHelper(${JSON.stringify(app)}, ['capture', '0'])).concat((await askHelper(${JSON.stringify(app)}, ['capture', '0'])).error ?? ''));
    appendFileSync(${JSON.stringify(out)}, process.argv[2] + ' ' + reply + '\\n');
    if (process.argv[2] === 'service') {
      execFileSync(process.execPath, [import.meta.filename, 'child']);
      appendFileSync(${JSON.stringify(out)}, 'done');
      setInterval(() => {}, 1000);
    }`);
  const file = join(root, 'job.plist');
  const job = { command: [process.execPath, '--disable-sigusr1', script, 'service'], path: process.env.PATH!, home: root, log: join(root, 'log') };
  writeFileSync(file, launchdPlist(job).replace(/(<key>Label<\/key><string>)[^<]+/, `$1${label}`));
  assert.equal(spawnSync('launchctl', ['bootstrap', domain, file]).status, 0);
  let text = '';
  for (let i = 0; i < 80 && !text.endsWith('done'); i++) {
    await sleep(250);
    try {
      text = readFileSync(out, 'utf8');
    } catch {
      // not yet
    }
  }
  // It gets past the check, to the permission that this copy of the app does not have.
  assert.deepEqual(text.split('\n'), ['service ["error","not-allowed"]', 'child ["error","not-the-service"]', 'done']);
});
