<div align="center">

<a href="#get-started"><img src="docs/images/hero.svg" alt="Phone to Agent: the same coding agent session in a terminal and on a phone. Works on Mac, Linux, and Windows, with iPhone and Android" width="100%"></a>

# Phone to Agent

**Your coding agents, in your pocket.**<br>
Check on them, answer them, and give them new work from your phone.

[![macOS: supported](https://img.shields.io/badge/macOS-supported-brightgreen?logo=apple)](#get-started)
[![Linux installation](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/linux.yml/badge.svg)](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/linux.yml)
[![Windows installation](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/windows.yml/badge.svg)](https://github.com/stephenlb/Phone-To-Agent/actions/workflows/windows.yml)

[**Get started**](#get-started) · [Guide](docs/GUIDE.md) · [Agents](docs/AGENTS.md) · [Security](docs/PROTOCOL.md)

</div>

## Get started

One command, one free account, one QR code.

**1. Run this on your computer**

Mac or Linux, in a terminal:

```bash
curl -fsSL https://stephenlb.github.io/Phone-To-Agent/install.sh | sh
```

Windows 10 or 11, in PowerShell:

```powershell
irm https://stephenlb.github.io/Phone-To-Agent/install.ps1 | iex
```

**2. Sign in** to Blocks.ai in the browser window that opens. It carries your encrypted messages.

**3. Scan the QR code** with your phone's camera, and tap **Pair**.

That's it. There is no app to install on the phone, and no administrator rights are needed on the computer.
It keeps running in the background and starts again when you log in. Your computer has to be
[awake](docs/GUIDE.md#good-to-know) for your phone to reach it.

> [!TIP]
> Rather not use a terminal? Paste the command into your coding agent and let it do the installation.

## What you can do

- **Pick up where you left off.** Follow open Claude and Codex sessions live, and write into them.
- **Start something new.** Chat with any agent on your computer, from anywhere.
- **Stay in control.** When Claude needs permission in a chat from your phone, tap **Allow** or **Deny**.
- **Show, don't type.** Send your agent a photo or screenshot.
- **See your computer's screen.** Get a screenshot of it on your phone, after a [short setup](docs/GUIDE.md#see-the-screen-of-your-computer) on some systems.
- **Queue up work.** Send several messages and close the app. They run one after the other.
- **Bring every computer.** Your Mac, Linux, and Windows computers and your servers, all in one app.

### Works with your agents

<table>
<tr>
<td align="center"><a href="docs/AGENTS.md"><img src="docs/images/agents/claude.svg" alt="" width="48" height="48"><br>Claude</a></td>
<td align="center"><a href="docs/AGENTS.md"><img src="docs/images/agents/codex.svg" alt="" width="48" height="48"><br>Codex</a></td>
<td align="center"><a href="docs/AGENTS.md"><img src="docs/images/agents/opencode.svg" alt="" width="48" height="48"><br>OpenCode</a></td>
<td align="center"><a href="docs/AGENTS.md"><img src="docs/images/agents/pi.svg" alt="" width="48" height="48"><br>Pi</a></td>
<td align="center"><a href="docs/AGENTS.md"><img src="docs/images/agents/omp.svg" alt="" width="48" height="48"><br>Oh My Pi (OMP)</a></td>
<td align="center"><a href="docs/AGENTS.md"><img src="docs/images/agents/freebuff.png" alt="" width="48" height="48"><br>Freebuff</a></td>
<td align="center"><a href="docs/AGENTS.md#custom-agents"><img src="docs/images/agents/custom.svg" alt="" width="48" height="48"><br>Your own agent</a></td>
</tr>
</table>

Some features [depend on the agent](docs/AGENTS.md) or [on the system](docs/GUIDE.md#good-to-know).

## Just ask your agent

There are no commands to learn. Tell the agent on your computer what you want:

- "Pair another phone"
- "Add my server user@server to Phone to Agent"
- "Add my website project to Phone to Agent"
- "Stop Phone to Agent"
- "Uninstall Phone to Agent"

Prefer to type them yourself? See [all commands](docs/GUIDE.md#commands).

## Private by design

<img src="docs/images/how-it-works.svg" alt="Your phone, to Blocks.ai, which sees only ciphertext, to the service on your computer, to your agents" width="100%">

Messages are end-to-end encrypted between your phone and your computer. You need no open ports, no VPN, and no server of
your own.

Treat a paired phone like a key to your computer: whoever holds it unlocked can use your agents. If you lose it, ask your
agent to remove it. More about [security](docs/PROTOCOL.md) and [permissions](docs/AGENTS.md#permissions).

## Learn more

| | |
|---|---|
| [Guide](docs/GUIDE.md) | Servers, open sessions, pictures, the screen, home screen icon, and all commands |
| [Agents](docs/AGENTS.md) | Supported agents, permissions, and adding your own |
| [Security](docs/PROTOCOL.md) | How pairing and encryption work, and their limits |
| [Development](docs/GUIDE.md#development) | Run it from source, test it, or fork it |

**Something not working?** Ask your agent to "check Phone to Agent", or run `~/.phone-to-agent/bin/phone-to-agent status`.
