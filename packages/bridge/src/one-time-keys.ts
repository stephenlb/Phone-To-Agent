/**
 * Key pairs that phones encrypt their next messages to, each used once. They exist only in memory:
 * after a restart they are gone, and phones ask for new ones.
 */
import { generateKeyPair, toBase64Url } from '@phone-to-agent/protocol';

/** Keys are lost when a reply does not arrive, so the oldest unused ones are dropped at some point. */
const MAX_PER_DEVICE = 64;

export class OneTimeKeys {
  private readonly devices = new Map<string, Map<string, Uint8Array>>();

  /** Creates key pairs and returns the public halves. */
  create(deviceId: string, count: number): string[] {
    const keys = this.devices.get(deviceId) ?? new Map<string, Uint8Array>();
    this.devices.set(deviceId, keys);
    const created = Array.from({ length: count }, () => {
      const { publicKey, secretKey } = generateKeyPair();
      const name = toBase64Url(publicKey);
      keys.set(name, secretKey);
      return name;
    });
    for (const name of [...keys.keys()].slice(0, Math.max(0, keys.size - MAX_PER_DEVICE))) this.erase(deviceId, name);
    return created;
  }

  get(deviceId: string, publicKey: string): Uint8Array | undefined {
    return this.devices.get(deviceId)?.get(publicKey);
  }

  erase(deviceId: string, publicKey: string): void {
    this.get(deviceId, publicKey)?.fill(0);
    this.devices.get(deviceId)?.delete(publicKey);
  }

  eraseAll(deviceId: string): void {
    for (const key of this.devices.get(deviceId)?.values() ?? []) key.fill(0);
    this.devices.delete(deviceId);
  }
}
