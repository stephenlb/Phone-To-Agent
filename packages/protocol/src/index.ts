/**
 * Phone to Agent wire protocol, v2. See docs/PROTOCOL.md.
 *
 * Shared by the bridge (Node) and the app (React Native), so it only uses
 * pure-JS crypto and web-standard globals (`crypto.getRandomValues`, TextEncoder).
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

const PAIRING_PREFIX = 'p2a1:';
const MAX_CLOCK_SKEW_MS = 10 * 60_000;
/** Keeps each sealed chunk well below Blocks' 16 KB inline-artifact limit. */
const FINAL_CHUNK_BYTES = 8 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---------------------------------------------------------------- encoding

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Value by character code. Searching the alphabet for each character is slow on phones. */
const B64_VALUES = new Uint8Array(128).fill(255);
for (let i = 0; i < B64.length; i++) B64_VALUES[B64.charCodeAt(i)] = i;

/** Two characters for each 12 bits. Adding them one by one is slow. */
const B64_PAIRS = Array.from({ length: 4096 }, (_, bits) => B64[bits >> 6]! + B64[bits & 63]!);

export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  const whole = bytes.length - (bytes.length % 3);
  for (let i = 0; i < whole; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64_PAIRS[n >> 12]! + B64_PAIRS[n & 4095]!;
  }
  for (let i = whole; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]!;
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new Error('invalid base64url');
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let pos = 0;
  for (let i = 0; i < text.length; i++) {
    const value = B64_VALUES[text.charCodeAt(i)] ?? 255;
    if (value === 255) throw new Error('invalid base64url');
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function randomId(): string {
  return toBase64Url(randomBytes(16));
}

// ----------------------------------------------------------------- pairing

/** Contents of the pairing QR code. Everything in here is secret. */
export interface PairingCode {
  /** Name of the bridge's agent on Blocks. */
  agentName: string;
  /** Blocks API key the phone uses to reach the bridge. */
  apiKey: string;
  deviceId: string;
  /** One-time secret. Replaced by a fresh device key when the phone claims it. */
  secret: Uint8Array;
  computerName: string;
}

export function encodePairingCode(code: PairingCode): string {
  const fields = [code.agentName, code.apiKey, code.deviceId, toBase64Url(code.secret), code.computerName];
  return PAIRING_PREFIX + toBase64Url(encoder.encode(JSON.stringify(fields)));
}

/** The web app. The code follows "#", which browsers do not send to the server. */
export const WEB_APP = 'https://stephenlb.github.io/Phone-To-Agent/';
export const INSTALL_COMMAND = `curl -fsSL ${WEB_APP}install.sh | sh`;
/** For PowerShell. */
export const INSTALL_COMMAND_WINDOWS = `irm ${WEB_APP}install.ps1 | iex`;

/** Also accepts a link that ends in the code. */
export function decodePairingCode(text: string): PairingCode {
  const trimmed = text.trim().replace(/^https:\/\/[^#]*#/, '');
  if (!trimmed.startsWith(PAIRING_PREFIX)) throw new Error('This is not a Phone to Agent pairing code.');
  try {
    const fields: unknown = JSON.parse(decoder.decode(fromBase64Url(trimmed.slice(PAIRING_PREFIX.length))));
    if (Array.isArray(fields) && fields.length === 5 && fields.every((field) => typeof field === 'string')) {
      const [agentName, apiKey, deviceId, secret, computerName] = fields as [string, string, string, string, string];
      const secretBytes = fromBase64Url(secret);
      if (secretBytes.length === 32) return { agentName, apiKey, deviceId, secret: secretBytes, computerName };
    }
  } catch {
    // handled below
  }
  throw new Error('The pairing code is incomplete or damaged.');
}

export interface KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export function generateKeyPair(): KeyPair {
  const secretKey = randomBytes(32);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

/**
 * Long-term device key. It proves who is talking; message keys also need one-time keys. Mixes an ephemeral X25519 exchange with the QR secret, so
 * a photo of an already used QR code does not reveal later messages.
 */
export function deriveDeviceKey(ownSecretKey: Uint8Array, peerPublicKey: Uint8Array, pairingSecret: Uint8Array): Uint8Array {
  const shared = x25519.getSharedSecret(ownSecretKey, peerPublicKey);
  return hkdf(sha256, shared, pairingSecret, encoder.encode('p2a/1 device-key'), 32);
}

// ---------------------------------------------------------------- messages

export interface AgentInfo {
  id: string;
  name: string;
  type: string;
}

/** Something an agent wants to do that needs the user's permission. */
export interface Approval {
  id: string;
  tool: string;
  /** Exactly what will happen, e.g. the full command. */
  detail: string;
}

export interface ToolUse {
  name: string;
  detail?: string;
}

export interface Progress {
  requestId: string;
  /** It waits until the agent is done with earlier messages of the same chat. */
  isQueued?: boolean;
  approvals: Approval[];
  text?: string;
  tools?: ToolUse[];
}

/**
 * All but `closed`: a program on the computer, usually a terminal, has the session open.
 * `waiting`: it asks something there, e.g. for permission.
 */
export type SessionState = 'working' | 'waiting' | 'open' | 'closed';

/** An agent session that was started on the computer. */
export interface SessionInfo {
  id: string;
  agentId: string;
  title: string;
  folder: string;
  state: SessionState;
  /** It is open in a terminal that the bridge can type into. */
  canType: boolean;
  updatedAt: number;
}

export interface HistoryItem {
  role: 'user' | 'agent';
  text: string;
  tools: ToolUse[];
}

/** A message that waits until the agent in a terminal is done. */
export interface QueuedMessage {
  id: string;
  text: string;
  /** Why it could not be delivered. It then stays until the phone removes it. */
  error?: string;
}

export type BridgeRequest =
  | { op: 'claim'; publicKey: string; deviceName: string }
  | { op: 'info' }
  /**
   * `sessionId` continues a closed session from `sessions`, or a copy of one that is open.
   * Messages of one conversation run one after the other. `newConversationId` is chosen by the phone, so that it can
   * send more messages before the first reply: the first one starts the conversation, and the others continue it.
   */
  | { op: 'chat'; agentId: string; text: string; conversationId?: string; newConversationId?: string; sessionId?: string; attachments?: string[] }
  /** One piece of a picture, a JPEG in standard base64. The phone chooses the id, and names it in `attachments` of a message. */
  | { op: 'attach'; id: string; index: number; total: number; data: string }
  | { op: 'sessions' }
  /**
   * Messages are left out if nothing changed since `known`, an earlier `updatedAt`. With `seen`, an earlier `version`,
   * the computer answers once something is different from then, or after `HOLD_MS`.
   */
  | { op: 'history'; agentId: string; sessionId: string; known?: number; seen?: string }
  /**
   * Types into the terminal in which a session is open, or presses Escape there. With `queue`, the message waits
   * on the computer until the agent is done, and `history` lists it until then. `unqueue` takes it back.
   */
  | { op: 'type'; agentId: string; sessionId: string; text: string; queue?: boolean; attachments?: string[] }
  | { op: 'unqueue'; sessionId: string; messageId: string }
  | { op: 'interrupt'; agentId: string; sessionId: string }
  /** Asks about chat requests without live events. Text and tools are only returned for `detail`. */
  | { op: 'progress'; requestIds: string[]; detail?: string }
  | { op: 'approve'; approvalId: string; allow: boolean }
  /** Takes a picture of the computer's screen. `display` counts from 0, the main one. */
  | { op: 'screenshot'; display?: number }
  /** The phone is done with an invitation from `sessions`. The id is the one in the pairing code. */
  | { op: 'invitation-done'; deviceId: string }
  | { op: 'unpair' };

/** How long the computer waits for news before it answers `history`. */
export const HOLD_MS = 20_000;

/** Pictures are made this small on the phone, as JPEG. */
export const MAX_ATTACHMENT_BYTES = 200 * 1024;
/** Per message. */
export const MAX_ATTACHMENTS = 4;
/** Characters of base64 in one `attach`. Blocks refuses requests of about 30 KB, and encryption adds a third. */
export const ATTACHMENT_PIECE = 18_000;

/** Blocks status message that tells the phone the bridge has started on its request. */
export const RECEIVED = 'received';

/** Live events, sent over the Blocks stream while the agent works. */
export type BridgeEvent =
  | { type: 'delta'; text: string }
  | ({ type: 'tool' } & ToolUse)
  | { type: 'approval'; approval: Approval }
  | { type: 'approval-done'; id: string };

/** Authoritative outcome, sent as Blocks artifacts when the request ends. */
export type BridgeResult =
  | { ok: true; op: 'claim'; publicKey: string; computerName: string; agents: AgentInfo[] }
  /**
   * `canQueue` is missing on older bridges, which refuse messages while the agent works.
   * `canAttach` is missing on older bridges, which do not take pictures.
   * `canScreenshot` is missing on older bridges, and false on computers without a screen.
   */
  | { ok: true; op: 'info'; computerName: string; agents: AgentInfo[]; canQueue?: boolean; canScreenshot?: boolean; canAttach?: boolean }
  | { ok: true; op: 'chat'; text: string; conversationId: string }
  /** `invitations` are pairing codes of computers that the user added from this one. */
  | { ok: true; op: 'sessions'; sessions: SessionInfo[]; invitations?: string[] }
  | { ok: true; op: 'invitation-done' }
  | { ok: true; op: 'attach' }
  | { ok: true; op: 'type' }
  | { ok: true; op: 'unqueue' }
  | { ok: true; op: 'interrupt' }
  /** `version` changes with anything else in here. It is missing on older bridges, which always answer right away. */
  | { ok: true; op: 'history'; state: SessionState; canType: boolean; updatedAt: number; messages?: HistoryItem[]; queued?: QueuedMessage[]; version?: string }
  /** Requests that are not listed have ended. */
  | { ok: true; op: 'progress'; running: Progress[] }
  | { ok: true; op: 'approve' }
  /** `image` is a JPEG in standard base64. `displays` is how many there are to choose from. */
  | { ok: true; op: 'screenshot'; image: string; width: number; height: number; display: number; displays: number }
  | { ok: true; op: 'unpair' }
  /** `isKeyUnknown`: the request was not read and did not run, because its one-time key is gone. */
  | { ok: false; error: string; conversationId?: string; isKeyUnknown?: boolean };

// ------------------------------------------------------------------ sealing

type Direction = 'request' | 'event' | 'final';

const NO_SECRET = new Uint8Array(0);

/**
 * Every message has its own key. It mixes the device key, which proves who is talking, with an
 * X25519 exchange between single-use keys that are erased afterwards. A device key that is stolen
 * later therefore does not open recorded messages. Each key has one direction, so a counter is a
 * safe nonce.
 */
function messageKey(
  deviceKey: Uint8Array,
  shared: Uint8Array,
  direction: Direction,
  requestId: string,
  phonePublicKey: string,
  bridgePublicKey: string,
): Uint8Array {
  const secret = new Uint8Array([...deviceKey, ...shared]);
  const context = `p2a/2 ${direction} ${phonePublicKey} ${bridgePublicKey}`;
  const key = hkdf(sha256, secret, encoder.encode(requestId), encoder.encode(context), 32);
  secret.fill(0);
  shared.fill(0);
  return key;
}

function exchange(ownSecretKey: Uint8Array, peerPublicKey: string): Uint8Array {
  try {
    return x25519.getSharedSecret(ownSecretKey, fromBase64Url(peerPublicKey));
  } catch {
    throw new Error('Message could not be decrypted.');
  }
}

function counterNonce(seq: number): Uint8Array {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setUint32(8, seq);
  return nonce;
}

function seal(key: Uint8Array, seq: number, aad: string, plaintext: Uint8Array): string {
  return toBase64Url(chacha20poly1305(key, counterNonce(seq), encoder.encode(aad)).encrypt(plaintext));
}

function open(key: Uint8Array, seq: number, aad: string, sealed: string): Uint8Array {
  try {
    return chacha20poly1305(key, counterNonce(seq), encoder.encode(aad)).decrypt(fromBase64Url(sealed));
  } catch {
    throw new Error('Message could not be decrypted.');
  }
}

export interface RequestEnvelope {
  v: 2;
  deviceId: string;
  requestId: string;
  /** The phone's public key for this message. */
  publicKey: string;
  /** The bridge's one-time public key this is sealed to. Missing in `claim` and `info`, which fetch such keys. */
  to?: string;
  sealed: string;
}

export interface SealedRequest {
  requestId: string;
  /** base64url. Opens the reply. Erase it afterwards. */
  secretKey: string;
  envelope: string;
}

export function sealRequest(
  deviceKey: Uint8Array,
  deviceId: string,
  request: BridgeRequest,
  to?: string,
  now = Date.now(),
): SealedRequest {
  const requestId = randomId();
  const own = generateKeyPair();
  const publicKey = toBase64Url(own.publicKey);
  const shared = to ? exchange(own.secretKey, to) : NO_SECRET;
  const key = messageKey(deviceKey, shared, 'request', requestId, publicKey, to ?? '');
  const sealed = seal(key, 0, deviceId, encoder.encode(JSON.stringify({ sentAt: now, request })));
  const envelope: RequestEnvelope = { v: 2, deviceId, requestId, publicKey, to, sealed };
  return { requestId, secretKey: toBase64Url(own.secretKey), envelope: JSON.stringify(envelope) };
}

export function parseEnvelope(text: string): RequestEnvelope {
  let value: (Partial<Omit<RequestEnvelope, 'v'>> & { v?: number }) | null = null;
  try {
    value = JSON.parse(text);
  } catch {
    // handled below
  }
  if (value?.v === 1) throw new Error('The app is too old for this computer. Please update the app.');
  // Ids become file names on the bridge, so their alphabet is enforced here.
  const isId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(id);
  const isKey = (key: unknown) => typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key);
  const isValid =
    value?.v === 2 &&
    isId(value.deviceId) &&
    isId(value.requestId) &&
    isKey(value.publicKey) &&
    (value.to === undefined || isKey(value.to)) &&
    typeof value.sealed === 'string';
  if (!isValid) throw new Error('Not a Phone to Agent request.');
  return value as RequestEnvelope;
}

/** `oneTimeSecret` belongs to `envelope.to`. Erase it once this succeeds. */
export function openRequest(
  deviceKey: Uint8Array,
  envelope: RequestEnvelope,
  oneTimeSecret?: Uint8Array,
  now = Date.now(),
): BridgeRequest {
  const { requestId, publicKey, to } = envelope;
  if (to && !oneTimeSecret) throw new Error('Message could not be decrypted.');
  const shared = to ? exchange(oneTimeSecret!, publicKey) : NO_SECRET;
  const key = messageKey(deviceKey, shared, 'request', requestId, publicKey, to ?? '');
  const { sentAt, request } = JSON.parse(decoder.decode(open(key, 0, envelope.deviceId, envelope.sealed)));
  if (typeof sentAt !== 'number' || Math.abs(now - sentAt) > MAX_CLOCK_SKEW_MS) {
    throw new Error('Request expired. Check that the phone and computer clocks are correct.');
  }
  // Without a one-time key the content would not stay secret if the device key leaks.
  if (!to && request?.op !== 'claim' && request?.op !== 'info') throw new Error('Unexpected request.');
  return request;
}

/** How long a bridge must remember request ids to rule out replays. */
export const REPLAY_WINDOW_MS = 2 * MAX_CLOCK_SKEW_MS;

export interface SealedEvent {
  seq: number;
  /** The bridge's public key for this reply. */
  publicKey: string;
  sealed: string;
}

/** What a reply contains: the outcome, and one-time keys for the phone's next messages. */
export interface Reply {
  result: BridgeResult;
  oneTimeKeys: string[];
}

/** Seals one reply, live events included, with a key pair of its own that is erased right away. */
export class ReplySealer {
  private readonly publicKey: string;
  private readonly eventKey: Uint8Array;
  private readonly finalKey: Uint8Array;
  private seq = 0;

  constructor(deviceKey: Uint8Array, { requestId, publicKey }: Pick<RequestEnvelope, 'requestId' | 'publicKey'>) {
    const own = generateKeyPair();
    this.publicKey = toBase64Url(own.publicKey);
    const shared = exchange(own.secretKey, publicKey);
    own.secretKey.fill(0);
    const derive = (direction: Direction) =>
      messageKey(deviceKey, shared.slice(), direction, requestId, publicKey, this.publicKey);
    this.eventKey = derive('event');
    this.finalKey = derive('final');
    shared.fill(0);
  }

  event(event: BridgeEvent): SealedEvent {
    const seq = this.seq++;
    return { seq, publicKey: this.publicKey, sealed: seal(this.eventKey, seq, 'event', encoder.encode(JSON.stringify(event))) };
  }

  /** Returns one or more chunks. The chunk count is authenticated, so truncation is detected. */
  finish(reply: Reply): string[] {
    const plaintext = encoder.encode(JSON.stringify(reply));
    const total = Math.max(1, Math.ceil(plaintext.length / FINAL_CHUNK_BYTES));
    return Array.from({ length: total }, (_, index) => {
      const chunk = plaintext.subarray(index * FINAL_CHUNK_BYTES, (index + 1) * FINAL_CHUNK_BYTES);
      const sealed = seal(this.finalKey, index, `final/${total}`, chunk);
      return JSON.stringify({ index, total, publicKey: this.publicKey, sealed });
    });
  }
}

export class ReplyOpener {
  private readonly deviceKey: Uint8Array;
  private readonly requestId: string;
  private readonly secretKey: Uint8Array;
  private readonly publicKey: string;
  private readonly keys = new Map<string, Uint8Array>();
  private next = 0;

  constructor(deviceKey: Uint8Array, { requestId, secretKey }: Pick<SealedRequest, 'requestId' | 'secretKey'>) {
    this.deviceKey = deviceKey;
    this.requestId = requestId;
    this.secretKey = fromBase64Url(secretKey);
    this.publicKey = toBase64Url(x25519.getPublicKey(this.secretKey));
  }

  /** Returns null for duplicates and stale events. */
  event(event: SealedEvent): BridgeEvent | null {
    if (!Number.isInteger(event?.seq) || event.seq < this.next) return null;
    const key = this.key('event', event.publicKey);
    const value = JSON.parse(decoder.decode(open(key, event.seq, 'event', event.sealed)));
    this.next = event.seq + 1;
    return value;
  }

  finish(chunks: string[]): Reply {
    const parts = new Map<number, Uint8Array>();
    let total = 0;
    for (const text of chunks) {
      const chunk = JSON.parse(text) as { index: number; total: number; publicKey: string; sealed: string };
      parts.set(chunk.index, open(this.key('final', chunk.publicKey), chunk.index, `final/${chunk.total}`, chunk.sealed));
      total = chunk.total;
    }
    if (total === 0 || parts.size !== total) throw new Error('The reply is incomplete.');
    const ordered = Array.from({ length: total }, (_, i) => parts.get(i)!);
    const joined = new Uint8Array(ordered.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of ordered) {
      joined.set(part, offset);
      offset += part.length;
    }
    return JSON.parse(decoder.decode(joined));
  }

  private key(direction: Direction, bridgePublicKey: string): Uint8Array {
    const id = `${direction} ${bridgePublicKey}`;
    let key = this.keys.get(id);
    if (!key) {
      const shared = exchange(this.secretKey, bridgePublicKey);
      key = messageKey(this.deviceKey, shared, direction, this.requestId, this.publicKey, bridgePublicKey);
      this.keys.clear(); // One reply has one key pair, so there is never a reason to keep more.
      this.keys.set(id, key);
    }
    return key;
  }
}

// ---------------------------------------------------------- data at rest

/** "p2a/1" is part of the format of data that is already stored. */
const storageKey = (key: Uint8Array, salt: string) =>
  hkdf(sha256, key, encoder.encode(salt), encoder.encode('p2a/1 final'), 32);

/** Encrypts data the app stores on the phone. */
export function sealLocal(key: Uint8Array, name: string, text: string): string {
  const salt = randomId();
  return `${salt}.${seal(storageKey(key, salt), 0, `local/${name}`, encoder.encode(text))}`;
}

export function openLocal(key: Uint8Array, name: string, stored: string): string {
  const [salt, sealed] = stored.split('.');
  return decoder.decode(open(storageKey(key, salt!), 0, `local/${name}`, sealed ?? ''));
}
