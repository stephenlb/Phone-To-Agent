# Phone to Agent

Chat with the AI agents on your home computers and servers from your phone.
Messages are end-to-end encrypted. No open ports, VPN, or server of your own.

```
 iPhone / Android app  ──►  Blocks.ai (sees only ciphertext)  ──►  bridge on your computer  ──►  your agents
```

Works with Claude, Codex, OpenCode, Pi, Oh My Pi (OMP), Freebuff, and [your own agent](docs/AGENTS.md#custom-agents).

## 1. Open the app

There is no store version yet. Run it with Expo Go, from a clone of this repository:

```bash
git clone https://github.com/stephenlb/Phone-To-Agent && cd Phone-To-Agent
npm install
npm run mobile      # scan the code with your phone
```

Install [Expo Go](https://expo.dev/go) on the phone first, and use the same Wi-Fi as the computer.
To try the app in a browser on your computer instead, press `w`. That is for development only: a browser does not
protect the keys as a phone does.

For a standalone app, use [Expo Build](https://docs.expo.dev/build/introduction/), and change the app ids in
`apps/mobile/app.json` first.

## 2. Connect your computer

You need Node.js 22.18 or later. In the cloned folder:

```bash
npm start
```

That is all. It signs you in to Blocks in your browser, finds your agents, shows a code to scan with the app, and
offers to keep running in the background and start at login. Repeat on every computer; the app shows them all.

To get the `phone-to-agent` command used below, run `npm link --workspace packages/bridge` once.
On a server without a browser, set `BLOCKS_API_KEY` to a key from <https://app.blocks.ai/manage/api-keys>.

## 3. Add your projects

Agents start in your home folder. Add one for each project you want to reach:

```bash
phone-to-agent add claude --id website --cwd ~/code/website
```

When Claude needs permission, the app shows exactly what it wants to do, with **Allow** and **Deny**.
Other agents follow the settings on the computer. See [permissions](docs/AGENTS.md#permissions).

## Continue a session from your computer

Tap **Sessions on this computer** to see the Claude and Codex sessions that are open there, and recent ones.

- **Open in a terminal:** you see it live. If you send a message, it continues in a copy, and the terminal keeps the
  original. Neither agent lets another program type into a session that is open.
- **Closed:** it continues where it stopped. Use `claude --resume` or `codex resume` to pick it up on the computer again.

## Commands

| Command | |
|---|---|
| `phone-to-agent` | Set up, go online, and pair the first phone |
| `pair`, `devices`, `revoke <device>` | Manage phones |
| `agents`, `add <type>`, `remove <id>` | Manage agents |
| `status`, `background on`, `background off` | Is it running? Should it? |

Background mode works on macOS and on Linux with systemd. On a Mac it also prevents sleep while plugged in.
Settings and the log are in `~/.phone-to-agent`. To remove a computer from Blocks, run
`blocks unregister <agentName>` with the name from `config.json` there.

## Repository

| Folder | |
|---|---|
| `apps/mobile` | The app: Expo, one codebase for iOS and Android |
| `packages/bridge` | The `phone-to-agent` command and the agent adapters |
| `packages/client` | Phone side of the connection, used by the app and the live test |
| `packages/protocol` | Encryption and message format |

```bash
npm test             # unit tests, offline
npm run typecheck
BLOCKS_API_KEY=... P2A_LIVE_AGENT=<registered agent name> npm run test:live   # over the real network
```

More: [agents and permissions](docs/AGENTS.md) · [protocol and security](docs/PROTOCOL.md)
