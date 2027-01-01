# Agents

```bash
phone-to-agent add <type> [--id ID] [--name NAME] [--cwd FOLDER] [-- extra arguments]
```

Everything after `--` is passed to the agent's command. Add the same type more than once, with different ids, for
different folders. Changes apply to the next message; pull to refresh the list in the app.

| Type | Runs | Live text | Remembers the conversation |
|---|---|---|---|
| `claude` | `claude -p` | yes | yes |
| `codex` | `codex exec` | per message | yes |
| `opencode` | `opencode run` | per message | yes |
| `pi`, `omp` | `pi` / `omp --mode json` | yes | yes |
| `freebuff` | `freebuff` inside tmux | no | until the bridge restarts |
| `custom` | your command | yes | up to you |

Install the agent and log in to it on the computer first.

**Freebuff** has no scripting mode, so the bridge types into its terminal UI and reads the screen once it has been
still for 8 seconds. This needs `tmux`, is slower, and some UI text can end up in replies.

**Codex** sessions that are open on the computer get your messages through the background server of Codex, so they show
up in the window there. Such a session keeps the settings of its window; the extra arguments above do not apply to it.

## Permissions

**Claude** runs in auto mode: it works without asking, and checks by itself whether an action is risky. If it still has to
ask, it asks on your phone. The app shows the full command or edit, and nothing happens until you tap Allow. Without
an answer in 30 minutes, it counts as Deny. What your Claude settings already allow does not ask.

The other agents cannot ask on the phone yet. They follow their settings on the computer:

| Type | By default | To allow more, for example |
|---|---|---|
| `claude` | Auto mode; asks on the phone if needed | `-- --permission-mode manual` asks *more*; `--no-approvals` turns auto mode off, and refuses instead of asking |
| `codex` | Your Codex settings; normally read-only | `-- --sandbox workspace-write` |
| `opencode` | Your OpenCode settings; anything that would ask is refused | `-- --auto` |
| `pi` | **Runs any command** | `-- --tools read,grep,find,ls` allows *less* |
| `omp` | Your OMP settings | `-- --approval-mode write` |
| `freebuff` | Its own behavior | |

**Whoever holds your unlocked, paired phone can use these agents, and can allow Claude to run any command.** To rule
that out, add Claude with `--no-approvals`.

## Custom agents

A picture from the phone is a file. The message names it at the end, in a line of its own:
`[Picture from the phone: /path/to/file.jpg]`.

Any program works. For each message, the bridge starts your command in `--cwd`, writes the message to stdin, and
shows what it prints to stdout, live.

```js
// my-agent.js
import { text } from 'node:stream/consumers';

const message = await text(process.stdin);
console.log(`You said: ${message}`);
```

```bash
phone-to-agent add custom --id echo --name Echo -- node my-agent.js
```

- **Conversations:** `P2A_CONVERSATION_ID` stays the same for a whole chat. Store history under it.
  `P2A_NEW_CONVERSATION` is `1` for the first message and `0` after that.
- **Errors:** exit with a non-zero code. The phone shows what you printed to stderr.
- **Stop:** the process and its children get `SIGTERM`, then `SIGKILL` after 5 seconds.

To also show tool use, add `--jsonl` and print one JSON object per line instead:

```jsonl
{"type":"tool","name":"search","detail":"weather in Paris"}
{"type":"text","text":"It is "}
{"type":"text","text":"sunny."}
{"type":"error","message":"Only if something went wrong"}
```

### Built-in support for another agent

Add an adapter in `packages/bridge/src/agents/index.ts`: a function that runs one turn, reports text, tools, and the
session id, and returns the full reply. The existing ones are about 20 lines each.
