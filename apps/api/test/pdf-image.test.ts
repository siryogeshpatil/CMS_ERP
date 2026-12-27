import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assemble } from '../src/rpt/export';
import { pdfImage } from '../src/rpt/image';
import { makePng } from './png';

describe('photos in PDFs', () => {
  it('decodes PNG rows and their filters to raw samples, dropping transparency', () => {
    const img = pdfImage(makePng(3, 4, 6, [0, 2]))!;
    expect(img).toMatchObject({ width: 3, height: 4 });
    expect(img.dict).toContain('/DeviceRGB');
    const raw = inflateSync(img.data);
    expect(raw.length).toBe(3 * 4 * 3);
    // Pixel (x=1, y=3) is samples 4..6 of row 3 in the RGBA source.
    expect([...raw.subarray((3 * 3 + 1) * 3, (3 * 3 + 1) * 3 + 3)]).toEqual([4, 5, 6].map((x) => (x * 7 + 3 * 13) & 0xff));
    expect(pdfImage(makePng(2, 2, 0, [0]))!.dict).toContain('/DeviceGray');
  });

  it('passes a JPEG through with its size, and leaves out what it cannot draw', () => {
    // SOI, then a baseline SOF0 for a 40 x 30 RGB image.
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 30, 0x00, 40, 0x03, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
    expect(pdfImage(jpg)).toMatchObject({ width: 40, height: 30, dict: expect.stringContaining('/DCTDecode') });
    expect(pdfImage(Buffer.from('%PDF-1.4'))).toBeNull();
    expect(pdfImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]))).toBeNull();
  });

  it('places images as XObjects every page can draw', () => {
    const pdf = assemble(['q 10 0 0 10 0 0 cm /Im1 Do Q'], 100, 100, [pdfImage(makePng(2, 2, 2, [0]))!]).toString('latin1');
    expect(pdf).toContain('/XObject << /Im1 7 0 R >>');
    expect(pdf).toContain('/Subtype /Image /Width 2 /Height 2');
  });
});
