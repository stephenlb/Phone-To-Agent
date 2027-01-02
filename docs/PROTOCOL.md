# Protocol and security

Code: `packages/protocol/src/index.ts`. Primitives come from the audited
[noble](https://paulmillr.com/noble/) libraries: X25519, HKDF-SHA256, and ChaCha20-Poly1305.
This protocol itself has not had an independent security review.

## Pairing

1. `pair` creates a random device id and a 32-byte secret, valid for 10 minutes and one phone. The QR code holds both,
   plus the bridge's Blocks agent name and your Blocks API key.
2. The phone sends an ephemeral X25519 public key, encrypted with the secret. The bridge answers with its own.
3. Both derive the device key: `HKDF(X25519 shared secret, salt = QR secret)`. The QR secret then stops working, and
   a photo of a used code does not decrypt later messages.

### Computers added from another computer

`add-computer` runs the installer on the new computer over SSH and sends it the Blocks API key through that connection.
The new computer returns one pairing code for each paired phone. The first computer hands them to the phones in encrypted
replies to `sessions`, and deletes each once the phone is done with it. The phone then pairs as above, and shows which
computer added the new one. These codes are never displayed, and are valid for 7 days, because the user may not open the app
sooner. So **a paired computer can add computers to the app**, and whoever controls it can too.

## Messages

Each request is one Blocks task.

| Part | Carried by | Content |
|---|---|---|
| Request | task input | `{ v, deviceId, requestId, publicKey, to, sealed }` |
| Live events | task stream | `{ seq, publicKey, sealed }`: text and tool use |
| Result | task artifacts | `{ index, total, publicKey, sealed }`: the authoritative reply, in chunks of 8 KB |

- Every request and every reply has a new key pair; see below. Nonces are counters under those single-use keys.
- Requests carry a timestamp. The bridge refuses anything over 10 minutes old and remembers request ids for 20
  minutes, including across restarts, so a recorded request cannot be replayed.
- The number of result chunks is authenticated, so a shortened reply is detected.
- Permission requests travel as encrypted live events, and answers as separate requests. Only the phone that started the
  chat can see or answer them, once. Characters that could disguise a command are shown as codes.
- Only the chat on screen has a live connection, because phones allow few at a time. The app asks for the progress of
  the others in one encrypted request every 5 seconds.
- `sessions` and `history` let a paired phone read the Claude and Codex sessions on the computer, in any folder,
  including what was said there before pairing.
- `type` pastes a message into the tmux pane of an open session, and `interrupt` presses Escape there. The bridge types
  only while the agent is idle and in the foreground, so that text never answers a permission question or reaches the
  shell. A leading "!" is defused, because the agent would run the text as a shell command.
- `attach` sends a picture to the computer ahead of its message, in pieces of 18,000 characters, each a request of its own.
  The bridge accepts JPEGs up to 200 KB, stores them in `~/.phone-to-agent/attachments`, readable only by your user, and deletes
  those older than a week when the next one arrives. A phone can only refer to its own.
- `screenshot` lets a paired phone see the computer's screen, with whatever is on it. The picture is taken only on request,
  deleted from the computer once it is read, and kept by the app in memory only. It travels like any other result, as a
  JPEG of up to 300 KB.
- On a Mac, the app "Phone to Agent Screen" takes the picture, and only it has the permission for that. It is compiled and
  signed on the Mac, and macOS ties the permission to that exact build. It sends pictures only to the process that launchd runs
  as the service: not to other scripts, and not to the agents that the service starts. This does not stop a program that runs
  as your user and replaces the files of the service itself.
- Claude sessions take `type` and `interrupt` through a plugin that Claude Code loads in each of them. The bridge puts the
  message in `~/.phone-to-agent/sessions`, readable only by your user, and removes it if the session does not take it within
  4 seconds. Claude then asks for permission as usual, in the terminal. Programs that run as your user could write there too.
- Messages that arrive while the agent works wait on the computer, in order. In a chat, each waiting message is an open
  request, up to 16 at a time. For a session in a terminal, `type` with `queue` stores up to 20 messages, and `history`
  lists them to the phone that sent them. The bridge types one when the agent is idle, never while it asks for permission.
  The queue is in memory only: a restart of the bridge empties it. Nothing that a revoked phone left in it runs.
- `history` with `seen` is answered once the session differs from what the phone has, or after 20 seconds. At most 8 such
  requests wait at a time, and others are answered right away. The phone cancels its request when it leaves the chat.
- If the bridge does not acknowledge within 40 seconds, the phone cancels, so that an old message does not run later.

## A new key for every message

| Message | Sealed with an exchange between |
|---|---|
| Request | a new key pair of the phone, and a one-time key of the bridge (`to`) |
| Reply, with its live events | the phone's key pair from the request, and a new key pair of the bridge |

- The message key is `HKDF(device key + X25519 shared secret, salt = requestId)`, bound to the direction and to both
  public keys. The device key proves who is talking. The exchange keeps the content secret even if the device key leaks.
- Each side erases a secret key after its single use: the bridge once it has read the request, the phone once it has the
  reply. Until then the phone keeps it in the encrypted chat, so that a reply can be picked up after a restart.
- Every reply brings new one-time keys. The phone keeps up to 10, so chats can run side by side and a lost reply does no
  harm. The bridge keeps up to 64 per phone, in memory only.
- The phone gets its first keys with an `info` request, which is sealed with the device key only and says nothing but
  "info". The bridge refuses anything else without a one-time key.
- After a bridge restart its one-time keys are gone. It then says, in an authenticated reply, that it did not run the
  request, and the phone gets new keys and sends it again, once. A request that did run never gets this answer.

## What is protected

**Blocks and the network cannot** read or change messages, replies, tool use, or the names of your computers and
agents, and cannot make your agents do anything. Access to your Blocks account is not enough to use your agents: the
bridge only accepts requests encrypted with a paired device key.

**They can see** that a phone is talking to a bridge: when, how often, and how large messages are. They can also delay
or drop messages, or stop a running one.

**At rest:** on the phone, keys are in the iOS Keychain or Android Keystore, and chats are encrypted with a key kept
there. On the computer, keys are in `~/.phone-to-agent`, readable only by your user.

**The web app** encrypts its keys with a key that the browser does not reveal. Code that runs in the page could still use
it, so the page's policy allows no other code, and connections only to Blocks. You do trust GitHub Pages, and whoever can
push to this repository, to deliver the right page. The pairing code is in the part of the link after "#", which browsers
do not send, and the page removes it from the address.

**Voice input is an exception.** The browser's own speech to text may send the audio to the maker of the browser, such as
Google or Apple, before the app gets the text. The app itself neither stores nor sends audio. The resulting message is
encrypted like any other. Nothing is recorded unless you tap the microphone.

**Coding agents** that manage the service do not get to see pairing codes. The code is shown on a page on the computer
itself, or in the user's own terminal.

## Limits to know about

- **The phone holds your Blocks API key.** Blocks requires a credential, and this avoids running a server. If you lose
  a phone, `revoke` it *and* disable the key in the Blocks dashboard. Use a separate key for this project.
- **A stolen device key still lets the thief act as your phone** until you `revoke` it. It does not open recorded
  messages, but the phone's own chat history and the agents' logs on the computer are readable to whoever gets into them.
- **Erasing is best effort.** JavaScript can leave copies of a key in memory for a while.
- **The pairing code is a secret.** Whoever scans it first is paired. If your phone then fails to pair, run `devices`
  and revoke the stranger.
- Your agents still send your conversations to their own model providers.
