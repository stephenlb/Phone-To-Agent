/** Chrome on Android lets the page offer this. Safari does not: there it is in the Share menu. */
import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event {
  prompt: () => Promise<unknown>;
}

let add: (() => void) | undefined;
const listeners = new Set<() => void>();

function set(next: typeof add): void {
  add = next;
  listeners.forEach((listener) => listener());
}

addEventListener('beforeinstallprompt', (event) => {
  if (!/Android/.test(navigator.userAgent)) return;
  event.preventDefault(); // the app shows its own button
  set(() => {
    set(undefined); // the browser allows one use
    void (event as InstallEvent).prompt();
  });
});
addEventListener('appinstalled', () => set(undefined));

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Asks the user to add the app, or undefined if that is not possible or already done. */
export const useAddToHomeScreen = (): (() => void) | undefined => useSyncExternalStore(subscribe, () => add);
