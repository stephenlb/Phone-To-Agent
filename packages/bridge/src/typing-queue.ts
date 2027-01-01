/**
 * Messages from phones for sessions that are open on this computer. Each waits until the agent is done
 * with what it is working on. They are kept in memory only, so that none arrives days later.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { withoutPaths } from './attachments.ts';
import { type QueuedMessage, randomId } from '@phone-to-agent/protocol';

const MAX_PER_SESSION = 20;
const CHECK_MS = 2000;
/** Looking at a session starts a program, so this happens less often once it takes long. */
const SLOW_CHECK_MS = 5000;
const SLOW_AFTER_MS = 60_000;

interface Item extends QueuedMessage {
  deviceId: string;
  agentId: string;
  isSending?: boolean;
}

/** Enters a message, and resolves once the agent works on it. Resolves with false if the agent is busy. */
export type Deliver = (agentId: string, sessionId: string, text: string, onStart: () => boolean) => Promise<boolean>;

export class TypingQueue {
  private readonly sessions = new Map<string, Item[]>();
  private readonly active = new Set<string>();
  private readonly deliver: Deliver;
  private readonly isPaired: (deviceId: string) => boolean;

  constructor(deliver: Deliver, isPaired: (deviceId: string) => boolean) {
    this.deliver = deliver;
    this.isPaired = isPaired;
  }

  /** Whether messages are waiting for the session, or being entered. */
  isActive(sessionId: string): boolean {
    return this.active.has(sessionId);
  }

  add(deviceId: string, agentId: string, sessionId: string, text: string): void {
    const items = this.sessions.get(sessionId) ?? [];
    if (items.length >= MAX_PER_SESSION) throw new Error('Too many messages are waiting. Remove some, or wait until the agent is done.');
    this.sessions.set(sessionId, [...items, { id: randomId(), text, deviceId, agentId }]);
    if (!this.active.has(sessionId)) void this.run(sessionId);
  }

  /** What a phone has waiting, and what could not be delivered. Undefined if there is nothing. */
  list(deviceId: string, sessionId: string): QueuedMessage[] | undefined {
    const own = (this.sessions.get(sessionId) ?? []).filter((item) => item.deviceId === deviceId);
    return own.length > 0 ? own.map(({ id, text, error }) => ({ id, text: withoutPaths(text), error })) : undefined;
  }

  remove(deviceId: string, sessionId: string, id: string): void {
    const item = this.sessions.get(sessionId)?.find((candidate) => candidate.id === id && candidate.deviceId === deviceId);
    if (!item || item.isSending) throw new Error('The agent already has this message.');
    this.drop(sessionId, item);
  }

  private drop(sessionId: string, item: Item): void {
    const rest = (this.sessions.get(sessionId) ?? []).filter((candidate) => candidate !== item);
    if (rest.length > 0) this.sessions.set(sessionId, rest);
    else this.sessions.delete(sessionId);
  }

  private waiting(sessionId: string): Item[] {
    return (this.sessions.get(sessionId) ?? []).filter((item) => item.error === undefined);
  }

  private async run(sessionId: string): Promise<void> {
    this.active.add(sessionId);
    let since = Date.now();
    for (let [item] = this.waiting(sessionId); item; [item] = this.waiting(sessionId)) {
      const next = item;
      if (!this.isPaired(next.deviceId)) {
        this.drop(sessionId, next);
        continue;
      }
      // The user may take it back until the moment it is entered.
      const start = () => (next.isSending = this.waiting(sessionId).includes(next) && this.isPaired(next.deviceId));
      try {
        if (await this.deliver(next.agentId, sessionId, next.text, start)) {
          this.drop(sessionId, next);
          since = Date.now();
        } else await sleep(Date.now() - since < SLOW_AFTER_MS ? CHECK_MS : SLOW_CHECK_MS);
      } catch (error) {
        // The later messages may build on this one, so they do not go out either. The phone shows all of them.
        next.isSending = false;
        for (const failed of this.waiting(sessionId)) failed.error = error instanceof Error ? error.message : String(error);
      }
    }
    this.active.delete(sessionId);
  }
}
