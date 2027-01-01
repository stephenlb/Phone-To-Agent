/** Tells AI agents on this computer how to manage Phone to Agent, and connects open Claude sessions to it. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { linkPlugin } from './claude-link.ts';

const NAME = 'phone-to-agent';

/** The same file that "npx skills add" installs. It is next to the built program, or in this repository. */
function readSkill(): string {
  const files = [join(import.meta.dirname, 'SKILL.md'), join(import.meta.dirname, '..', '..', '..', 'skills', NAME, 'SKILL.md')];
  return readFileSync(files.find(existsSync)!, 'utf8');
}

/** Most agents, such as Codex, read the first folder. Claude only reads its own. */
const skillFolders = () => [join(homedir(), '.agents', 'skills', NAME), join(homedir(), '.claude', 'skills', NAME)];
/** Separate, because "npx skills add" replaces the folder of the skill. */
const linkFolder = () => join(homedir(), '.claude', 'skills', `${NAME}-link`);

function write(folder: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}

export function installSkill(): void {
  // Where earlier versions put these.
  rmSync(join(homedir(), '.codex', 'skills', NAME), { recursive: true, force: true });
  for (const name of ['.claude-plugin', 'hooks']) rmSync(join(homedir(), '.claude', 'skills', NAME, name), { recursive: true, force: true });

  const skill = readSkill();
  for (const folder of skillFolders()) write(folder, { 'SKILL.md': skill });
  write(linkFolder(), linkPlugin());
}

export function removeSkill(): void {
  for (const folder of [...skillFolders(), linkFolder()]) rmSync(folder, { recursive: true, force: true });
}
