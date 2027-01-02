# Guide

Everything beyond the [quick start](../README.md).

- [Put it on your home screen](#put-it-on-your-home-screen)
- [Servers, and more computers](#servers-and-more-computers)
- [Sessions that are already running](#sessions-that-are-already-running)
- [Show your agent a picture](#show-your-agent-a-picture)
- [Speak instead of typing](#speak-instead-of-typing)
- [See the screen of your computer](#see-the-screen-of-your-computer)
- [When an agent needs you](#when-an-agent-needs-you)
- [Several messages at once](#several-messages-at-once)
- [Let any agent control it](#let-any-agent-control-it)
- [Commands](#commands)
- [Good to know](#good-to-know)
- [Development](#development)

## Put it on your home screen

- **Android:** tap **Add to home screen** in the app.
- **iPhone:** in Safari, tap Share, then **Add to Home Screen**. The new icon starts empty, because iOS keeps it apart from
  Safari. So ask your agent to "pair another phone", and scan that code from the new icon.

## Servers, and more computers

A server needs no screen, no signing in, and no code to scan. First [set up your own computer](../README.md#get-started). Then tell the agent
on it:

```
Add my server user@server to Phone to Agent
```

It installs over your SSH connection, and the server then appears in the app by itself. Your agent runs `phone-to-agent add-computer user@server`. It needs SSH login with a key; with a password, run that
command yourself. The new computer needs macOS, or Linux with systemd, and gets your Blocks API key.

For a computer that you cannot reach over SSH, or that runs Windows, repeat [the installation](../README.md#get-started) on it. If a server is your only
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

## Show your agent a picture

Tap **＋** next to the message to attach up to 4 screenshots or photos. The app makes them smaller and sends them, end-to-end
encrypted, which takes a few seconds each. Location and camera details are left out.

| Where | How the agent gets it |
|---|---|
| Chats with Claude and Codex, and open Codex sessions | It sees the picture right away |
| Claude sessions that are open in a terminal | It opens the file, and may ask for permission in the terminal first |
| Other agents | The message names the file. Whether they can look at it depends on the agent and its model |

The computer keeps them for a week or longer, in `~/.phone-to-agent/attachments`, and deletes them when you remove the phone.

## Speak instead of typing

Tap the microphone next to the message and speak. You see a waveform, not the words. **↑** sends what you said, after any
text that was already in the field, and **×** throws the recording away. If you leave the app while recording, the words
up to then are put in the text field.

Your browser turns the speech into text, in the language of the browser. Many browsers send the audio to their maker for
this, for example to Google or Apple. See [security](PROTOCOL.md#what-is-protected). Without a microphone button, your browser
has no speech to text. If it says that it is not available, which can happen in the home screen app on an iPhone, use the
microphone on the keyboard.

## See the screen of your computer

Tap **Screen** next to a computer or in a chat. The computer takes a screenshot and sends it, end-to-end encrypted. Tap the
picture to zoom. With several displays, choose one below it. Neither the computer nor the phone keeps the picture.

- **Mac:** needs macOS 14 and Apple's command line tools (`xcode-select --install`). Run `phone-to-agent allow-screen` once,
  and allow **Phone to Agent Screen**. This is a small app that is built on your Mac, so that Node.js, which runs all kinds of
  scripts, does not need the permission. An update that changes this app asks again.
- **Windows:** the screen must be unlocked.
- **Linux:** needs ImageMagick, and on Wayland also `grim`, `gnome-screenshot`, or `spectacle`. All displays are in one picture.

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

The installation adds a [skill](../skills/phone-to-agent/SKILL.md) for Claude, Codex, and the other agents that read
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
| `allow-screen` | Mac only: let your phones see the screen |
| `agents`, `add <type>`, `remove <id>` | Manage agents. Installed ones are found automatically |
| `uninstall` | Remove it, with all settings and pairings |

New chats start in your home folder. Add an agent for each project you want to start chats in:
`add claude --id website --cwd ~/code/website`. See [agents and permissions](AGENTS.md).

## Good to know

- **On a Mac**, it starts when you log in, not before, and keeps the Mac awake while it is plugged in.
- **On Linux** with systemd, it starts at boot.
- On Windows and Linux, turn off sleep in the settings to stay reachable.
- **On Windows**, it starts when you log in, and needs no administrator rights. Codex sessions in a terminal cannot be
  typed into, because there is no tmux, and Freebuff does not work. For Codex, it cannot see which sessions are open: close a session
  there before you continue it on the phone.
- **The web app keeps your keys in the browser**, which protects them less than a phone's keychain does. Safari deletes
  them if you do not open the page for a week; then pair again. On the home screen it keeps them.

## Development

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
