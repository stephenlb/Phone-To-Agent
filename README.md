# Phone to Agent

Reach the coding agents on your home computers and servers from your phone.
Messages are end-to-end encrypted. No open ports, VPN, or server of your own.

```
 phone: app or web page  ──►  Blocks.ai (sees only ciphertext)  ──►  service on your computer  ──►  your agents
```

Works with Claude, Codex, OpenCode, Pi, Oh My Pi (OMP), Freebuff, and [your own agent](docs/AGENTS.md#custom-agents).

## Get started

**1. Paste this into the coding agent on your computer:**

```
Install Phone to Agent on this computer, so that I can reach my coding agents from my phone.
Follow the guide at https://raw.githubusercontent.com/stephenlb/Phone-To-Agent/main/INSTALL.md
```

**2. Sign in to Blocks.ai (free)** in the browser window that opens.

**3. Scan the QR code that appears** with your phone's camera. This opens the web app and pairs your phone.

That is all. It runs in the background, and starts when you log in.

Later, just ask your agent: "stop Phone to Agent", "pair another phone", "add my website project to Phone to Agent", or
"uninstall Phone to Agent".

## More computers and servers

Tell the agent on a computer that is already paired:

```
Add my server user@server to Phone to Agent
```

It installs over your SSH connection, and the server then appears in the app by itself: no signing in, and no code to
scan. Your agent runs `phone-to-agent add-computer user@server`. It needs SSH login with a key; with a password, run that
command yourself. The new computer needs macOS, or Linux with systemd, and gets your Blocks API key.

For a computer that you cannot reach over SSH, repeat the steps above. If a server without a screen is your first computer,
run this there. It shows the QR code in the terminal:

```bash
curl -fsSL https://stephenlb.github.io/Phone-To-Agent/install.sh | sh
```

## Sessions that are already running

The app shows the Claude and Codex sessions that are open on each computer, also those from before the installation.

| The session is | What you can do |
|---|---|
| open in [tmux](https://github.com/tmux/tmux/wiki) | Follow it live, type into it, and interrupt it |
| open in another terminal | Follow it live. Your messages continue in a copy, and the terminal keeps the original |
| closed | Continue it where it stopped. Later, `claude --resume` or `codex resume` shows it on the computer |

Other terminals do not let a background service type into them. To make a session fully reachable, start it in tmux:
`tmux new claude`. Permission questions in a terminal have to be answered there; in chats that you start on the phone,
the app asks you, with **Allow** and **Deny**.

## Commands

Your agent runs these for you. The command is `~/.phone-to-agent/bin/phone-to-agent`.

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

- macOS starts the service when you log in, not before. Linux with systemd starts it at boot.
- On a Mac, it also prevents sleep while plugged in.
- **The web app keeps your keys in the browser**, which protects them less than a phone's keychain does. Safari deletes
  them if you do not open the page for a week; then pair again.

## The app for iOS and Android

There is no store version yet. To run it with [Expo Go](https://expo.dev/go), with the phone on the same Wi-Fi:

```bash
git clone https://github.com/stephenlb/Phone-To-Agent && cd Phone-To-Agent
npm install
npm run mobile      # scan the code with your phone, or press "w" for a browser
```

For a standalone app, use [Expo Build](https://docs.expo.dev/build/introduction/), and change the app ids in
`apps/mobile/app.json` first.

## Repository

| Folder | |
|---|---|
| `apps/mobile` | The app: Expo, one codebase for iOS, Android, and the web |
| `packages/bridge` | The `phone-to-agent` command and the agent adapters |
| `packages/client` | Phone side of the connection, used by the app and the live test |
| `packages/protocol` | Encryption and message format |

```bash
npm start            # install from this clone instead of from the web page
npm test             # unit tests, offline
npm run typecheck
npm run build:web    # the web page and the installer, in dist-web
BLOCKS_API_KEY=... P2A_LIVE_AGENT=<registered agent name> npm run test:live   # over the real network
```

`.github/workflows/pages.yml` publishes the web page and the installer. A fork also has to change `WEB_APP` in
`packages/protocol/src/index.ts`, `baseUrl` in `apps/mobile/app.json`, and the address in `INSTALL.md`.

More: [agents and permissions](docs/AGENTS.md) · [protocol and security](docs/PROTOCOL.md)
