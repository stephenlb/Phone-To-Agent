<div align="center">

<a href="#get-started"><img src="docs/images/hero.svg" alt="Phone to Agent: the same coding agent session in a terminal and on a phone. Works on Mac, Linux, and Windows, with iPhone and Android" width="100%"></a>

# Phone to Agent

**Reach the coding agents on your home computers and servers from your phone.**

**Works on Mac (Apple silicon and Intel), Linux, and Windows, with iPhone and Android phones**

[![macOS: supported](https://img.shields.io/badge/macOS-supported-brightgreen?logo=apple)](#1-install-it-on-your-computer)
[![Linux installation](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/linux.yml/badge.svg)](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/linux.yml)
[![Windows installation](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/windows.yml/badge.svg)](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/windows.yml)

[**Get started**](#get-started) · [Servers](#servers-and-more-computers) · [Commands](#commands) · [Agents](docs/AGENTS.md) · [Security](docs/PROTOCOL.md)

</div>

## Why you will like it

| | |
|---|---|
| 💬 **Pick up where you are** | Follow open Claude and Codex sessions live, write into them, and stop them |
| ✅ **Stay in control** | Claude works in auto mode in chats that you start on the phone. If it still has to ask, answer with **Allow** or **Deny** |
| 📥 **Keep typing** | Send several messages at once. They queue on the computer, even if you close the app |
| 🖥️ **Every computer in one app** | Mac, Linux, and Windows. Add a server over SSH with one sentence to your agent |
| 🔒 **Private** | Messages are end-to-end encrypted. No open ports, VPN, or server of your own |

Works with **Claude**, **Codex**, **OpenCode**, **Pi**, **Oh My Pi (OMP)**, **Freebuff**, and
[your own agent](docs/AGENTS.md#custom-agents).

<img src="docs/images/how-it-works.svg" alt="Your phone, to Blocks.ai, which sees only ciphertext, to the service on your computer, to your agents" width="100%">

## Get started

### 1. Install it on your computer

Run this in a terminal, or paste it into your coding agent.

**Mac** (Apple silicon or Intel) **and Linux**, in Terminal

```bash
curl -fsSL https://stephenlb.github.io/Phone-To-Agent/install.sh | sh
```

**Windows 10 and 11**, in PowerShell

```powershell
irm https://stephenlb.github.io/Phone-To-Agent/install.ps1 | iex
```

### 2. Sign in to Blocks.ai

An account is free. Use the browser window that opens. A QR code then appears there.

### 3. Scan the QR code

Use your phone's camera, and tap **Pair**. There is no app to install.

That is all. It runs in the background, and starts when you log in.

> [!TIP]
> Later, just ask your agent: "stop Phone to Agent", "pair another phone", "add my website project to Phone to Agent", or
> "uninstall Phone to Agent".

## Servers, and more computers

A server needs no screen, no signing in, and no code to scan. First set up your own computer as above. Then tell the agent
on it:

```
Add my server user@server to Phone to Agent
```

It installs over your SSH connection, and the server then appears in the app by itself. Your agent runs `phone-to-agent add-computer user@server`. It needs SSH login with a key; with a password, run that
command yourself. The new computer needs macOS, or Linux with systemd, and gets your Blocks API key.

For a computer that you cannot reach over SSH, or that runs Windows, repeat the steps above on it. If a server is your only
computer, run the command in a terminal there: it shows a link to open on another device, and then the QR code.

## Sessions that are already running

The app shows the Claude and Codex sessions that are open on each computer, also those from before the installation.

| The session is | What you can do |
|---|---|
| Claude, in any terminal, also over SSH | Follow it live, write into it, and stop it. Both screens show everything |
| Codex, in any terminal | The same |
| Codex, an older version or with `--no-daemon`, outside [tmux](https://github.com/tmux/tmux/wiki) | Follow it live. Your messages continue in a copy, and the terminal keeps the original |
| closed | Continue it where it stopped. Later, `claude --resume` or `codex resume` shows it on the computer |

Claude takes the messages itself, through a small plugin that the installation puts in
`~/.claude/skills/phone-to-agent-link`. Sessions that were open before the installation have to be restarted once, with
`claude --continue`. It needs a recent version of Claude Code. Codex takes them through its own background server,
which recent versions start by themselves. With older versions of either, start the session in tmux: `tmux new codex`. Permission questions in a terminal have to be answered there; in chats that you start on the phone,
the app asks you, with **Allow** and **Deny**.

## When an agent needs you

While the app is on screen, the phone vibrates and chimes when a terminal asks something or its agent is done, and when a
chat asks for your permission. In a browser, tap the page once first, because browsers allow no sound before that.
iPhones cannot vibrate from a web page, so there you only hear the chime. With the app in the background or the phone
locked, there is no alert; you get it when you come back.

## Several messages at once

You do not have to wait for a reply. Messages that you send while the agent works are queued on the computer, and run one
after the other, also if you close the app. **Cancel** takes one back. **Stop** ends only what the agent is doing now, and
it then goes on with the next message. Restarting the service or the computer empties the queue.

## Let any agent control it

The installation adds a [skill](skills/phone-to-agent/SKILL.md) for Claude, Codex, and the other agents that read
`~/.agents/skills`. To add only the skill, for example so that an agent can do the installation for you:

```bash
npx skills add https://github.com/stephenlb/Phone-To-Agent --skill phone-to-agent
```

## Commands

Your agent runs these for you. The command is `~/.phone-to-agent/bin/phone-to-agent`, and on Windows
`~/.phone-to-agent/bin/phone-to-agent.cmd`.

| Command | |
|---|---|
| `status`, `logs` | Is it running? What went wrong? |
| `start`, `stop`, `restart`, `autostart on\|off` | Control the background service |
| `pair`, `devices`, `revoke <device>` | Manage phones |
| `add-computer <user@server>` | Set up another computer over SSH |
| `agents`, `add <type>`, `remove <id>` | Manage agents. Installed ones are found automatically |
| `uninstall` | Remove it, with all settings and pairings |

New chats start in your home folder. Add an agent for each project you want to start chats in:
`add claude --id website --cwd ~/code/website`. See [agents and permissions](docs/AGENTS.md).

### Good to know

- **On a Mac**, it starts when you log in, not before, and keeps the Mac awake while it is plugged in.
- **On Linux** with systemd, it starts at boot.
- On Windows and Linux, turn off sleep in the settings to stay reachable.
- **On Windows**, it starts when you log in, and needs no administrator rights. Codex sessions in a terminal cannot be
  typed into, because there is no tmux, and Freebuff does not work. For Codex, it cannot see which sessions are open: close a session
  there before you continue it on the phone.
- **The web app keeps your keys in the browser**, which protects them less than a phone's keychain does. Safari deletes
  them if you do not open the page for a week; then pair again. On the home screen it keeps them.

## On your home screen (optional)

- **Android:** tap **Add to home screen** in the app.
- **iPhone:** in Safari, tap Share, then **Add to Home Screen**. The new icon starts empty, because iOS keeps it apart from
  Safari. So ask your agent to "pair another phone", and scan that code from the new icon.

## Development

<details>
<summary><b>Repository layout, scripts, and forks</b></summary>

| Folder | |
|---|---|
| `apps/mobile` | The app: Expo, one codebase for iOS, Android, and the web |
| `packages/bridge` | The `phone-to-agent` command and the agent adapters |
| `packages/client` | Phone side of the connection, used by the app and the live test |
| `packages/protocol` | Encryption and message format |
| `skills/phone-to-agent` | The skill that tells agents how to manage it |

```bash
npm start            # install from this clone instead of from the web page
npm test             # unit tests, offline
npm run typecheck
npm run mobile       # the native app for iOS and Android, in Expo Go. There is no store version yet
npm run build:web    # the web page and the installer, in dist-web
BLOCKS_API_KEY=... P2A_LIVE_AGENT=<registered agent name> npm run test:live   # over the real network
```

`.github/workflows/pages.yml` publishes the web page and the installer. A fork also has to change `WEB_APP` in
`packages/protocol/src/index.ts`, `baseUrl` in `apps/mobile/app.json`, and the address in `INSTALL.md`.

</details>

More: [agents and permissions](docs/AGENTS.md) · [protocol and security](docs/PROTOCOL.md)
