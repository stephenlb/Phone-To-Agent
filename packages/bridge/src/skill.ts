/** Tells coding agents on this computer how to manage Phone to Agent when the user asks. */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { linkPlugin } from './claude-link.ts';

const skill = (command: string) => `---
name: phone-to-agent
description: Manage Phone to Agent, the background service that lets the user reach the coding agents on this computer from their phone. Use when the user wants to start, stop, uninstall, or check it, pair a phone, remove a phone, add another computer or server, or add an agent or project to it.
---

# Phone to Agent

Run commands with \`${command}\`:

| The user wants | Command |
|---|---|
| to know if it works | \`status\` (\`status --json\` for details) |
| to turn it on or off | \`start\`, \`stop\`, \`restart\` |
| it not to start with the computer | \`autostart off\` (undo: \`autostart on\`) |
| to connect a phone | \`pair\` |
| another computer or server on the phone | \`add-computer user@server\` |
| to see or remove phones | \`devices\`, \`revoke <device>\` |
| an agent in another folder | \`add claude --id website --cwd ~/code/website\` |
| to see or remove agents | \`agents\`, \`remove <id>\` |
| to find out what went wrong | \`logs\` |
| to get rid of it | \`uninstall --yes\`, after the user confirmed |

- \`stop\` lasts until the next login, unless \`autostart off\` is set too.
- \`pair\` opens a page with a QR code for the user. Do not read, print, or copy pairing codes: they give access to this
  computer. If it says that there is no screen, ask the user to run it in a terminal of their own.
- \`add-computer\` uses the user's own SSH access, and takes up to a few minutes, so allow it 10. The user's phones then show
  the new computer by themselves. Use only a server that the user named.
- Do not open \`~/.phone-to-agent/config.json\` or \`~/.phone-to-agent/devices\`. They hold keys.
`;

const folders = () =>
  ['.claude', '.codex']
    .map((agent) => join(homedir(), agent))
    .filter((agent) => existsSync(agent))
    .map((agent) => join(agent, 'skills', 'phone-to-agent'));

export function installSkill(command: string): void {
  for (const folder of folders()) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), skill(command));
    if (!folder.startsWith(join(homedir(), '.claude'))) continue;
    for (const [name, text] of Object.entries(linkPlugin())) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), text);
    }
  }
}

export function removeSkill(): void {
  for (const folder of folders()) rmSync(folder, { recursive: true, force: true });
}
