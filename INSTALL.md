# Installing Phone to Agent (for coding agents)

You are reading this because a user asked you to install Phone to Agent on their computer. It is a background service
that lets the user reach the coding agents on this computer from their phone. Messages are end-to-end encrypted.

The user only has to sign in and scan a QR code. Do the rest without asking: their request to install it is their OK.

## Install

```bash
curl -fsSL https://stephenlb.github.io/Phone-To-Agent/install.sh | sh
```

On Windows, this works in any shell:

```
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://stephenlb.github.io/Phone-To-Agent/install.ps1 | iex"
```

This takes a minute or two. It installs into `~/.phone-to-agent` without administrator rights, brings its own Node.js if
there is none, and opens a browser window for the user to sign in to Blocks.ai, which carries the encrypted messages.

Then **tell the user what the command says they should do, and finish**. Do not wait or check: after the sign-in, the
installation completes by itself and shows the QR code.

- **Do not ask for a Blocks API key**, and do not read or print pairing codes. Both would end up in this conversation, and
  they give access to the user's computer.
- The command can be repeated safely. Repeating it is also how to update.

## Another computer or a server

If Phone to Agent is already on this computer and paired with a phone, the user can have you add others that they reach over
SSH. The phone then shows them by itself. Allow it 10 minutes:

```bash
~/.phone-to-agent/bin/phone-to-agent add-computer user@server
```

## If the user says that it did not work

On Windows, the command below ends in `.cmd`.

```bash
~/.phone-to-agent/bin/phone-to-agent status    # what is it waiting for?
~/.phone-to-agent/bin/phone-to-agent logs      # what went wrong?
~/.phone-to-agent/bin/phone-to-agent pair      # shows a new QR code
```

## Afterwards

The user can ask you to stop, start, or uninstall it, to pair another phone, or to add a project. The installation adds a
skill named `phone-to-agent` for Claude Code, Codex, and other agents. For all commands: `~/.phone-to-agent/bin/phone-to-agent help`.

To uninstall, once the user has confirmed: `~/.phone-to-agent/bin/phone-to-agent uninstall --yes`.

It starts at login, and needs macOS, or Linux with systemd. A paired phone can chat with the agents on this computer, read
their past sessions, and type into open ones.
