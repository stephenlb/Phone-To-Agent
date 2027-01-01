---
name: phone-to-agent
description: Install, control, and troubleshoot Phone to Agent, the background service that lets the user reach the coding agents on this computer from their phone. Use when the user wants to install, start, stop, update, uninstall, or check it, pair or remove a phone, add another computer or server, or add an agent or project to it.
---

# Phone to Agent

The command is `~/.phone-to-agent/bin/phone-to-agent`. On Windows, it is `~/.phone-to-agent/bin/phone-to-agent.cmd`.
Below, it is called `phone-to-agent`, but it is not in the PATH: always use the full path.

## If that file does not exist, install it

The user's request is their OK. On macOS and Linux:

```bash
curl -fsSL https://stephenlb.github.io/Phone-To-Agent/install.sh | sh
```

On Windows:

```
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://stephenlb.github.io/Phone-To-Agent/install.ps1 | iex"
```

It takes a minute or two. Then tell the user what the command says they should do, and finish. Do not wait: after the user
has signed in, it completes by itself. The same command updates an existing installation, and keeps its settings.

For a server that the user reaches over SSH, do not install it there. Use `add-computer` on a computer that is already paired.

## Commands

| The user wants | Command |
|---|---|
| to know if it works | `phone-to-agent status` (`status --json` for details) |
| to turn it on or off | `phone-to-agent start`, `stop`, `restart` |
| it not to start with the computer | `phone-to-agent autostart off` (undo: `autostart on`) |
| to connect a phone | `phone-to-agent pair` |
| another computer or server on the phone | `phone-to-agent add-computer user@server` |
| to see or remove phones | `phone-to-agent devices`, `revoke <device>` |
| to see this Mac's screen on the phone | `phone-to-agent allow-screen`, then the user allows it on the screen |
| an agent in another folder | `phone-to-agent add claude --id website --cwd ~/code/website` |
| to see or remove agents | `phone-to-agent agents`, `remove <id>` |
| to find out what went wrong | `phone-to-agent logs` |
| to get rid of it | `phone-to-agent uninstall --yes`, after the user confirmed |
| anything else | `phone-to-agent help` |

- `stop` lasts until the next login, unless `autostart off` is set too.
- `add` takes these types: claude, codex, opencode, pi, omp, freebuff, custom. Installed agents are found automatically.
- `pair` opens a page with a QR code for the user. If it says that there is no screen, ask the user to run it in a terminal
  of their own.
- `add-computer` uses the user's own SSH access, and takes up to a few minutes, so allow it 10. The user's phones then show
  the new computer by themselves. Use only a server that the user named.

## Keep secrets out of the conversation

- Do not read, print, or copy pairing codes, and do not ask for a Blocks API key. They give access to this computer.
- Do not open `~/.phone-to-agent/config.json`, `~/.phone-to-agent/devices`, or `~/.phone-to-agent/sessions`.
