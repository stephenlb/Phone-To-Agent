/**
 * Phone to Agent wire protocol, v1. See docs/PROTOCOL.md.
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

export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += B64[n & 63]!;
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new Error('invalid base64url');
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let pos = 0;
  for (const char of text) {
    const value = B64.indexOf(char);
    if (value < 0) throw new Error('invalid base64url');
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

export function decodePairingCode(text: string): PairingCode {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PAIRING_PREFIX)) throw new Error('This is not a Phone to Agent pairing code.');
  let fields: unknown;
  try {
    fields = JSON.parse(decoder.decode(fromBase64Url(trimmed.slice(PAIRING_PREFIX.length))));
  } catch {
    throw new Error('The pairing code is incomplete or damaged.');
  }
  if (!Array.isArray(fields) || fields.length !== 5 || fields.some((f) => typeof f !== 'string')) {
    throw new Error('The pairing code is incomplete or damaged.');
  }
  const [agentName, apiKey, deviceId, secret, computerName] = fields as [string, string, string, string, string];
  const secretBytes = fromBase64Url(secret);
  if (secretBytes.length !== 32) throw new Error('The pairing code is incomplete or damaged.');
  return { agentName, apiKey, deviceId, secret: secretBytes, computerName };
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
 * Long-term device key. Mixes an ephemeral X25519 exchange with the QR secret, so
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
  approvals: Approval[];
  text?: string;
  tools?: ToolUse[];
}

export type BridgeRequest =
  | { op: 'claim'; publicKey: string; deviceName: string }
  | { op: 'info' }
  | { op: 'chat'; agentId: string; text: string; conversationId?: string }
  /** Asks about chat requests without live events. Text and tools are only returned for `detail`. */
  | { op: 'progress'; requestIds: string[]; detail?: string }
  | { op: 'approve'; approvalId: string; allow: boolean }
  | { op: 'unpair' };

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
  | { ok: true; op: 'info'; computerName: string; agents: AgentInfo[] }
  | { ok: true; op: 'chat'; text: string; conversationId: string }
  /** Requests that are not listed have ended. */
  | { ok: true; op: 'progress'; running: Progress[] }
  | { ok: true; op: 'approve' }
  | { ok: true; op: 'unpair' }
  | { ok: false; error: string; conversationId?: string };

// ------------------------------------------------------------------ sealing

type Direction = 'request' | 'event' | 'final';

/**
 * Every request gets its own keys (HKDF salted with its random id), one per
 * direction, so a simple counter is a safe nonce.
 */
function messageKey(deviceKey: Uint8Array, requestId: string, direction: Direction): Uint8Array {
  return hkdf(sha256, deviceKey, encoder.encode(requestId), encoder.encode(`p2a/1 ${direction}`), 32);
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
  v: 1;
  deviceId: string;
  requestId: string;
  sealed: string;
}

export function sealRequest(
  deviceKey: Uint8Array,
  deviceId: string,
  request: BridgeRequest,
  now = Date.now(),
): { requestId: string; envelope: string } {
  const requestId = randomId();
  const plaintext = encoder.encode(JSON.stringify({ sentAt: now, request }));
  const sealed = seal(messageKey(deviceKey, requestId, 'request'), 0, deviceId, plaintext);
  const envelope: RequestEnvelope = { v: 1, deviceId, requestId, sealed };
  return { requestId, envelope: JSON.stringify(envelope) };
}

export function parseEnvelope(text: string): RequestEnvelope {
  let value: Partial<RequestEnvelope> | null = null;
  try {
    value = JSON.parse(text);
  } catch {
    // handled below
  }
  // Ids become file names on the bridge, so their alphabet is enforced here.
  const isId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(id);
  if (value?.v !== 1 || !isId(value.deviceId) || !isId(value.requestId) || typeof value.sealed !== 'string') {
    throw new Error('Not a Phone to Agent request.');
  }
  return value as RequestEnvelope;
}

export function openRequest(deviceKey: Uint8Array, envelope: RequestEnvelope, now = Date.now()): BridgeRequest {
  const key = messageKey(deviceKey, envelope.requestId, 'request');
  const { sentAt, request } = JSON.parse(decoder.decode(open(key, 0, envelope.deviceId, envelope.sealed)));
  if (typeof sentAt !== 'number' || Math.abs(now - sentAt) > MAX_CLOCK_SKEW_MS) {
    throw new Error('Request expired. Check that the phone and computer clocks are correct.');
  }
  return request;
}

/** How long a bridge must remember request ids to rule out replays. */
export const REPLAY_WINDOW_MS = 2 * MAX_CLOCK_SKEW_MS;

export interface SealedEvent {
  seq: number;
  sealed: string;
}

export class EventSealer {
  private readonly key: Uint8Array;
  private seq = 0;

  constructor(deviceKey: Uint8Array, requestId: string) {
    this.key = messageKey(deviceKey, requestId, 'event');
  }

  seal(event: BridgeEvent): SealedEvent {
    const seq = this.seq++;
    return { seq, sealed: seal(this.key, seq, 'event', encoder.encode(JSON.stringify(event))) };
  }
}

export class EventOpener {
  private readonly key: Uint8Array;
  private next = 0;

  constructor(deviceKey: Uint8Array, requestId: string) {
    this.key = messageKey(deviceKey, requestId, 'event');
  }

  /** Returns null for duplicates and stale events. */
  open(event: SealedEvent): BridgeEvent | null {
    if (!Number.isInteger(event?.seq) || event.seq < this.next) return null;
    const value = JSON.parse(decoder.decode(open(this.key, event.seq, 'event', event.sealed)));
    this.next = event.seq + 1;
    return value;
  }
}

/** Seals a result as one or more chunks. The chunk count is authenticated, so truncation is detected. */
export function sealResult(deviceKey: Uint8Array, requestId: string, result: BridgeResult): string[] {
  const key = messageKey(deviceKey, requestId, 'final');
  const plaintext = encoder.encode(JSON.stringify(result));
  const total = Math.max(1, Math.ceil(plaintext.length / FINAL_CHUNK_BYTES));
  return Array.from({ length: total }, (_, index) => {
    const chunk = plaintext.subarray(index * FINAL_CHUNK_BYTES, (index + 1) * FINAL_CHUNK_BYTES);
    return JSON.stringify({ index, total, sealed: seal(key, index, `final/${total}`, chunk) });
  });
}

export function openResult(deviceKey: Uint8Array, requestId: string, chunks: string[]): BridgeResult {
  const key = messageKey(deviceKey, requestId, 'final');
  const parts = new Map<number, Uint8Array>();
  let total = 0;
  for (const text of chunks) {
    const chunk = JSON.parse(text) as { index: number; total: number; sealed: string };
    parts.set(chunk.index, open(key, chunk.index, `final/${chunk.total}`, chunk.sealed));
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

// ---------------------------------------------------------- data at rest

/** Encrypts data the app stores on the phone. */
export function sealLocal(key: Uint8Array, name: string, text: string): string {
  const salt = randomId();
  return `${salt}.${seal(messageKey(key, salt, 'final'), 0, `local/${name}`, encoder.encode(text))}`;
}

export function openLocal(key: Uint8Array, name: string, stored: string): string {
  const [salt, sealed] = stored.split('.');
  return decoder.decode(open(messageKey(key, salt!, 'final'), 0, `local/${name}`, sealed ?? ''));
}
