/** Notices when an agent starts to need the user, and alerts them once. */
import type { Approval, SessionState } from '@phone-to-agent/protocol';
import { alertUser } from './alert';

/** Several agents that need the user at about the same time make one alert. */
const MIN_PAUSE_MS = 2000;
let lastAlert = 0;

function alertOnce(): void {
  if (Date.now() - lastAlert < MIN_PAUSE_MS) return;
  lastAlert = Date.now();
  alertUser();
}

/** The last known state of sessions in terminals. */
const states = new Map<string, SessionState>();

/** A terminal needs the user when it asks something, and when the agent in it is done. */
export function noticeSession(computerId: string, sessionId: string, state: SessionState): void {
  // The computer also says "closed" if it could not find out.
  if (state === 'closed') return;
  const key = `${computerId}/${sessionId}`;
  const before = states.get(key);
  states.set(key, state);
  if ((state === 'waiting' && before !== 'waiting') || (state === 'open' && before === 'working')) alertOnce();
}

const noticed = new Set<string>();

/** Chats that were started on the phone ask for permission here, and not in a terminal. */
export function noticeApprovals(approvals: Approval[]): void {
  const fresh = approvals.filter(({ id }) => !noticed.has(id));
  for (const { id } of fresh) noticed.add(id);
  if (fresh.length > 0) alertOnce();
}
