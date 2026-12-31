/**
 * Browsers have no keychain. Secrets are encrypted with a key that the browser keeps and does not
 * reveal, not even to this page. That is weaker than on a phone: code that runs in this page can
 * still use the key. So the page loads no code from elsewhere; see scripts/build-web.mjs.
 */
import { fromBase64Url, toBase64Url } from '@phone-to-agent/protocol';

const PREFIX = 'v1.';
let wrappingKey: Promise<CryptoKey> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('phone-to-agent', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getWrappingKey(): Promise<CryptoKey> {
  wrappingKey ??= (async () => {
    const database = await openDatabase();
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    // One transaction, so that two open tabs agree on the key.
    return new Promise<CryptoKey>((resolve, reject) => {
      const transaction = database.transaction('keys', 'readwrite');
      const keys = transaction.objectStore('keys');
      let key = fresh;
      const existing = keys.get('wrapping');
      existing.onsuccess = () => {
        if (existing.result) key = existing.result;
        else keys.put(fresh, 'wrapping');
      };
      transaction.oncomplete = () => resolve(key);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  })();
  return wrappingKey;
}

export async function getSecret(name: string): Promise<string | null> {
  const stored = localStorage.getItem(`secret.${name}`);
  if (stored === null) return null;
  if (!stored.startsWith(PREFIX)) {
    await setSecret(name, stored); // saved unprotected by an earlier version
    return stored;
  }
  const [iv, sealed] = stored.slice(PREFIX.length).split('.').map((part) => new Uint8Array(fromBase64Url(part)));
  const additionalData = new TextEncoder().encode(name);
  const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv!, additionalData }, await getWrappingKey(), sealed!);
  return new TextDecoder().decode(text);
}

export async function setSecret(name: string, value: string): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(name);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, await getWrappingKey(), new TextEncoder().encode(value));
  localStorage.setItem(`secret.${name}`, `${PREFIX}${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`);
}

export async function deleteSecret(name: string): Promise<void> {
  localStorage.removeItem(`secret.${name}`);
}
