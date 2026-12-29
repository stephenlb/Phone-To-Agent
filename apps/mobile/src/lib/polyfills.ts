import { getRandomValues, randomUUID } from 'expo-crypto';

// Hermes has no WebCrypto. The protocol and the Blocks SDK need these two functions.
if (!globalThis.crypto?.getRandomValues || !globalThis.crypto.randomUUID) {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...globalThis.crypto, getRandomValues, randomUUID },
  });
}

process.env.LOG_LEVEL ??= 'warn'; // Blocks SDK
