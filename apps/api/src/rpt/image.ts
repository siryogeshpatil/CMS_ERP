import { deflateSync, inflateSync } from 'node:zlib';

/** An image ready to place in a PDF: its dictionary entries and its stream bytes. */
export interface PdfImage {
  width: number;
  height: number;
  /** /ColorSpace, /BitsPerComponent and /Filter entries. */
  dict: string;
  data: Buffer;
}

/** Reads a JPEG's size and colour components; a baseline or progressive JPEG goes into a PDF as it is. */
function jpeg(b: Buffer): PdfImage | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = b.readUInt16BE(i + 5);
      const width = b.readUInt16BE(i + 7);
      const comps = b[i + 9];
      const space = comps === 1 ? '/DeviceGray' : comps === 3 ? '/DeviceRGB' : comps === 4 ? '/DeviceCMYK' : null;
      if (!space || !width || !height) return null;
      const decode = comps === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : '';
      return { width, height, dict: `/ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode${decode}`, data: b };
    }
    i += 2 + len;
  }
  return null;
}

/** Decodes an 8-bit, non-interlaced PNG to raw grey or RGB samples, dropping any transparency. */
function png(b: Buffer): PdfImage | null {
  let i = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  const idat: Buffer[] = [];
  while (i + 8 <= b.length) {
    const len = b.readUInt32BE(i);
    const name = b.toString('latin1', i + 4, i + 8);
    const body = b.subarray(i + 8, i + 8 + len);
    if (name === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      type = body[9];
      interlace = body[12];
    } else if (name === 'PLTE') palette = Buffer.from(body);
    else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    i += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!width || !height || depth !== 8 || interlace !== 0 || !channels || (type === 3 && !palette) || width * height > 25_000_000) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const up = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0;
      const u = up ? up[x] : 0;
      const c = up && x >= channels ? up[x - channels] : 0;
      let v = src[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += u;
      else if (filter === 3) v += (a + u) >> 1;
      else if (filter === 4) {
        const p = a + u - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - u);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
      } else if (filter !== 0) return null;
      row[x] = v & 0xff;
    }
  }
  const grey = type === 0 || type === 4;
  const out = Buffer.alloc(width * height * (grey ? 1 : 3));
  for (let p = 0; p < width * height; p++) {
    if (type === 0) out[p] = pixels[p];
    else if (type === 4) out[p] = pixels[p * 2];
    else if (type === 3) palette!.copy(out, p * 3, pixels[p] * 3, pixels[p] * 3 + 3);
    else pixels.copy(out, p * 3, p * channels, p * channels + 3);
  }
  return { width, height, dict: `/ColorSpace ${grey ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8 /Filter /FlateDecode`, data: deflateSync(out) };
}

/** A JPEG or PNG photo for a PDF, or null if it is a kind or variant we do not draw (it is then left out). */
export function pdfImage(b: Buffer): PdfImage | null {
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return png(b);
  return null;
}
