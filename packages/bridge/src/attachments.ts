/**
 * Pictures that a phone attaches to its messages. They arrive in pieces and become files, because every agent can open
 * a file. The message names them, in a line of its own, all the way to the agent. Adapters that can hand over the picture
 * itself find it there.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from '@phone-to-agent/protocol';
import { jpegSize } from './jpeg.ts';

const ID = /^[A-Za-z0-9_-]{22}$/;
const MAX_PIECES = 32;
/** Per phone, of pictures that are still arriving. */
const MAX_ARRIVING = 8;
const ARRIVING_MS = 10 * 60_000;
/** Agents may come back to a picture later in a chat. */
const KEEP_MS = 7 * 24 * 60 * 60_000;

// Only files that this program wrote, so that no other path in a message is opened.
const LINE = /\s*\[Picture from the phone: ((?:[^\]\n]*[\\/])attachments[\\/][\w-]{22}[\\/][\w-]{22}\.jpg)\]/g;

/** Titles of sessions can end in the middle. */
const CUT_OFF = /\s*\[Picture from the phone: [^\]\n]*$/;

const withPictures = (text: string, files: string[]) =>
  [text.trim() || 'Look at the attached picture.', ...files.map((file) => `[Picture from the phone: ${file}]`)].join('\n\n');

/** The files that a message names. */
export const picturesIn = (text: string): string[] => [...text.matchAll(LINE)].map(([, file]) => file!).filter(existsSync);

/** The message as the phone shows it. */
export const withoutPaths = (text: string): string => text.replace(LINE, '\n\n[Picture]').replace(CUT_OFF, '\n\n[Picture]').trim();

interface Arriving {
  deviceId: string;
  pieces: (string | undefined)[];
  since: number;
}

export class Attachments {
  private readonly dir: string;
  private readonly arriving = new Map<string, Arriving>();

  constructor(home: string) {
    this.dir = join(home, 'attachments');
  }

  /** Takes one piece. With the last one, the picture is stored. */
  add(deviceId: string, { id, index, total, data }: { id: string; index: number; total: number; data: string }): void {
    const isValid =
      ID.test(id) && Number.isInteger(total) && total > 0 && total <= MAX_PIECES &&
      Number.isInteger(index) && index >= 0 && index < total && typeof data === 'string';
    if (!isValid) throw new Error('Unexpected request.');
    for (const [key, { since }] of this.arriving) if (since < Date.now() - ARRIVING_MS) this.arriving.delete(key);
    const key = `${deviceId}/${id}`;
    let item = this.arriving.get(key);
    if (!item) {
      if ([...this.arriving.values()].filter((other) => other.deviceId === deviceId).length >= MAX_ARRIVING) throw new Error('Too many pictures at once.');
      item = { deviceId, pieces: Array.from({ length: total }), since: Date.now() };
      this.arriving.set(key, item);
    }
    if (item.pieces.length !== total) throw new Error('Unexpected request.');
    item.pieces[index] = data;
    if (Buffer.byteLength(item.pieces.join(''), 'base64') > MAX_ATTACHMENT_BYTES) {
      this.arriving.delete(key);
      throw new Error('The picture is too large.');
    }
    if (item.pieces.some((piece) => piece === undefined)) return;
    this.arriving.delete(key);
    const picture = Buffer.from(item.pieces.join(''), 'base64');
    if (picture[0] !== 0xff || picture[1] !== 0xd8) throw new Error('This is not a picture that can be sent.');
    jpegSize(picture);
    this.removeOld();
    const folder = join(this.dir, deviceId);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, `${id}.jpg`), picture, { mode: 0o600 });
  }

  /** Adds the pictures of this phone to a message. */
  compose(deviceId: string, text: unknown, ids: unknown = []): string {
    if (typeof text !== 'string' || !Array.isArray(ids) || ids.length > MAX_ATTACHMENTS) throw new Error('Unexpected request.');
    if (ids.length === 0) {
      if (!text.trim()) throw new Error('The message is empty.');
      return text;
    }
    const files = ids.map((id) => {
      const file = join(this.dir, deviceId, `${id}.jpg`);
      if (!ID.test(id) || !existsSync(file)) throw new Error('The computer no longer has the picture. Attach it again.');
      return file;
    });
    return withPictures(text, files);
  }

  private removeOld(): void {
    if (!existsSync(this.dir)) return;
    for (const folder of readdirSync(this.dir)) {
      for (const name of readdirSync(join(this.dir, folder))) {
        const file = join(this.dir, folder, name);
        if (statSync(file).mtimeMs < Date.now() - KEEP_MS) rmSync(file, { force: true });
      }
    }
  }
}
