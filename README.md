# Phone to Agent

Chat with the AI agents on your home computers and servers from your phone.
Messages are end-to-end encrypted. No open ports, VPN, or server of your own.

```
 iPhone / Android app  ──►  Blocks.ai (sees only ciphertext)  ──►  bridge on your computer  ──►  your agents
```

Works with Claude, Codex, OpenCode, Pi, Oh My Pi (OMP), Freebuff, and [your own agent](docs/AGENTS.md#custom-agents).

## Set up a computer

You need Node.js 22.18 or later, and a Blocks API key from <https://app.blocks.ai/manage/api-keys>.

```bash
git clone https://github.com/stephenlb/Phone-To-Agent && cd Phone-To-Agent
npm install
npm link --workspace packages/bridge   # adds the phone-to-agent command

phone-to-agent init     # asks for your API key and finds installed agents
phone-to-agent start    # keep this running
```

`init` registers the computer as a **private** agent on Blocks. The agents it finds work in your home folder.
Add one for each project you want to reach:

```bash
phone-to-agent add claude --id website --cwd ~/code/website -- --permission-mode acceptEdits
```

Agents cannot ask you for permission from the phone, so what they may do is decided here.
Read [permissions](docs/AGENTS.md#permissions) before you allow more.

The computer must stay awake. On a Mac: `caffeinate -is phone-to-agent start`.

## Run the app

```bash
npm run mobile
```

Open it in Expo Go on your phone by scanning the code in the terminal. For a standalone app, use
[Expo Build](https://docs.expo.dev/build/introduction/), and change the app ids in `apps/mobile/app.json` first.

Then run `phone-to-agent pair` on the computer and scan its code in the app.
Repeat for every computer; the app shows them all.

## Commands

| Command | |
|---|---|
| `init`, `start` | Set up, go online |
| `pair`, `devices`, `revoke <device>` | Manage phones |
| `agents`, `add <type>`, `remove <id>` | Manage agents |

Settings are in `~/.phone-to-agent`. To remove a computer from Blocks, run `blocks unregister <agentName>` with the
name from `config.json` there.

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
