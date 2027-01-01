/** Throws if it is not a JPEG. */
export function jpegSize(jpeg: Buffer): { width: number; height: number } {
  // Segments follow each other, each with its length. The size is in the one that starts the frame.
  for (let at = 2; at + 9 < jpeg.length && jpeg[at] === 0xff; at += 2 + jpeg.readUInt16BE(at + 2)) {
    const marker = jpeg[at + 1]!;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { width: jpeg.readUInt16BE(at + 7), height: jpeg.readUInt16BE(at + 5) };
  }
  throw new Error('This is not a picture.');
}
