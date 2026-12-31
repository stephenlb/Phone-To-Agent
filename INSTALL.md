# Installing Phone to Agent (for coding agents)

You are reading this because a user asked you to install Phone to Agent on their computer. It is a background service
that lets the user reach the coding agents on this computer from their phone. Messages are end-to-end encrypted.

## Before you start

Tell the user in a sentence or two what will happen, and get their OK if they have not given it:

- It installs into `~/.phone-to-agent`, and runs in the background from login on. No administrator rights are needed.
- A paired phone can chat with the agents on this computer, read their past sessions, and type into open ones.
- It needs a free Blocks.ai account, which carries the encrypted messages. A browser window opens for signing in.

It needs macOS, or Linux with systemd, and Node.js 22.18 or later (`node --version`). If Node.js is missing or too old,
ask the user how they would like to install it.

## Install

```bash
npm install --prefix ~/.phone-to-agent/app --no-audit --no-fund https://stephenlb.github.io/Phone-To-Agent/phone-to-agent.tgz
~/.phone-to-agent/app/node_modules/.bin/phone-to-agent install
```

The second command waits for the user to sign in, so give it up to 10 minutes. It can be repeated safely.

- **It says that there is no screen**, e.g. over SSH: ask the user to run the command it prints in a terminal of their own.
- **Do not ask for a Blocks API key in the chat**, and do not read or print pairing codes. Both would end up in this
  conversation, and they give access to the user's computer.

## Pair the phone

At the end, a page with a QR code opens on the computer. Tell the user to scan it with the camera of their phone within
10 minutes. That opens the web app and pairs it. For a new code, run `~/.phone-to-agent/bin/phone-to-agent pair`.

## Check

```bash
~/.phone-to-agent/bin/phone-to-agent status
```

It should say that the computer is online, and list the agents it found and the paired phone. If something is wrong, look at
`~/.phone-to-agent/bin/phone-to-agent logs`.

## Afterwards

Tell the user that they can ask you to stop, start, or uninstall it, to pair another phone, or to add a project. A skill
named `phone-to-agent` was added for Claude Code and Codex. For all commands: `~/.phone-to-agent/bin/phone-to-agent help`.

To update, run both install commands again. To uninstall, once the user has confirmed:
`~/.phone-to-agent/bin/phone-to-agent uninstall --yes`.
