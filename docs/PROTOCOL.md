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

## Messages

Each request is one Blocks task.

| Part | Carried by | Content |
|---|---|---|
| Request | task input | `{ v, deviceId, requestId, sealed }` |
| Live events | task stream | `{ seq, sealed }`: text and tool use |
| Result | task artifacts | `{ index, total, sealed }`: the authoritative reply, in chunks of 8 KB |

- Every request has a random id and its own keys: `HKDF(device key, salt = requestId)`, one per direction. Nonces are
  counters under those single-use keys.
- Requests carry a timestamp. The bridge refuses anything over 10 minutes old and remembers request ids for 20
  minutes, including across restarts, so a recorded request cannot be replayed.
- The number of result chunks is authenticated, so a shortened reply is detected.
- Permission requests travel as encrypted live events, and answers as separate requests. Only the phone that started the
  chat can see or answer them, once. Characters that could disguise a command are shown as codes.
- Only the chat on screen has a live connection, because phones allow few at a time. The app asks for the progress of
  the others in one encrypted request every 5 seconds.
- If the bridge does not acknowledge within 40 seconds, the phone cancels, so that an old message does not run later.

## What is protected

**Blocks and the network cannot** read or change messages, replies, tool use, or the names of your computers and
agents, and cannot make your agents do anything. Access to your Blocks account is not enough to use your agents: the
bridge only accepts requests encrypted with a paired device key.

**They can see** that a phone is talking to a bridge: when, how often, and how large messages are. They can also delay
or drop messages, or stop a running one.

**At rest:** on the phone, keys are in the iOS Keychain or Android Keystore, and chats are encrypted with a key kept
there. On the computer, keys are in `~/.phone-to-agent`, readable only by your user.

## Limits to know about

- **The phone holds your Blocks API key.** Blocks requires a credential, and this avoids running a server. If you lose
  a phone, `revoke` it *and* disable the key in the Blocks dashboard. Use a separate key for this project.
- **No forward secrecy after pairing.** Someone who records your traffic and later steals a device key can read those
  recordings. Pair again to get a new key.
- **The pairing code is a secret.** Whoever scans it first is paired. If your phone then fails to pair, run `devices`
  and revoke the stranger.
- Your agents still send your conversations to their own model providers.
