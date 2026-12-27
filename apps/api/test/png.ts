import { crc32, deflateSync } from 'node:zlib';

/** A real PNG, `w` by `h`, of the given colour type, with each row's filter as given. */
export function makePng(w: number, h: number, type: 2 | 6 | 0, filters: number[]): Buffer {
  const ch = { 0: 1, 2: 3, 6: 4 }[type];
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const px = Buffer.alloc(w * ch);
    for (let x = 0; x < w * ch; x++) px[x] = (x * 7 + y * 13) & 0xff;
    // Filter 0 (none) writes the bytes as they are; filter 2 (up) writes the difference from the row above.
    const f = filters[y % filters.length];
    const out = Buffer.alloc(w * ch);
    for (let x = 0; x < w * ch; x++) out[x] = f === 2 && y ? (px[x] - (((x * 7 + (y - 1) * 13) & 0xff))) & 0xff : px[x];
    rows.push(Buffer.concat([Buffer.from([f === 2 && y ? 2 : 0]), out]));
  }
  const chunk = (name: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(name, 'latin1'), body])));
    return Buffer.concat([len, Buffer.from(name, 'latin1'), body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = type;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
