import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runProcess } from '../src/agents/process.ts';
import { findOnWindows, isWindows, windowsCommandLine } from '../src/windows.ts';

const root = mkdtempSync(join(tmpdir(), 'p2a win-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('programs that npm installed run without cmd.exe, and others only with harmless arguments', { skip: !isWindows }, async () => {
  const path = process.env.PATH;
  try {
    process.env.PATH = `${root};${path}`;
    mkdirSync(join(root, 'node_modules', 'tool'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'tool', 'cli.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    writeFileSync(join(root, 'tool'), '#!/bin/sh\n'); // npm adds this for Git Bash
    const shim = 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n\r\n';
    writeFileSync(join(root, 'tool.cmd'), `@ECHO off\r\n${shim}endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n`);
    writeFileSync(join(root, 'plain.cmd'), '@echo [%1]\r\n');
    assert.equal(findOnWindows('tool')?.toLowerCase(), join(root, 'tool.cmd').toLowerCase());
    assert.equal(findOnWindows('missing-tool'), undefined);

    const run = async (command: string, args: string[]) => {
      let output = '';
      const { code } = await runProcess({ command, args, cwd: root, signal: new AbortController().signal, onOutput: (text) => (output += text) });
      assert.equal(code, 0);
      return output.trim();
    };
    const hostile = ['a b', '"& echo hacked', '%PATH%', 'x\ny'];
    assert.deepEqual(JSON.parse(await run('tool', hostile)), hostile);
    assert.equal(await run('plain', ['fine']), '[fine]');
    assert.throws(() => windowsCommandLine('plain', ['a & b']), /safely/);
  } finally {
    process.env.PATH = path;
  }
});
