import QRCode from 'qrcode';
import { assemble } from '../rpt/export';
import { PdfText } from '../rpt/pdf-text';

export interface Letter {
  number: string;
  title: string;
  body: string;
  signatory: string;
  institutionName: string;
  issuedOn: string;
  /** Where anyone can check it is genuine, and its check code; printed with a QR code. */
  verify?: { url: string; code: string };
}

/** The page where a certificate or letter is checked, with its number and code filled in. */
export const verifyUrl = (base: string, number: string, code: string) =>
  `${base.replace(/\/+$/, '')}/verify?number=${encodeURIComponent(number)}&code=${encodeURIComponent(code)}`;

/** PDF drawing operators for a QR code of `text`, its bottom-left corner at (x, y), `size` points wide. */
export function qrOps(text: string, x: number, y: number, size: number): string {
  const m = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const cell = size / m.size;
  const out: string[] = ['0 g'];
  for (let r = 0; r < m.size; r++)
    for (let c = 0; c < m.size; c++)
      if (m.get(r, c)) out.push(`${(x + c * cell).toFixed(2)} ${(y + size - (r + 1) * cell).toFixed(2)} ${cell.toFixed(2)} ${cell.toFixed(2)} re`);
  out.push('f');
  return out.join('\n');
}

/** Breaks text into lines that fit a width, keeping the writer's own line breaks and blank lines. */
export function wrap(text: string, width: number, size: number, pt: PdfText): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (line && pt.width(next, size) > width) {
        out.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    out.push(line);
  }
  return out;
}

export const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** A portrait A4 letter: the institution's name, number and date, title, body, and who signs it. */
export function letterPdf(l: Letter): Buffer {
  const W = 595;
  const H = 842;
  const M = 64;
  const pt = new PdfText();
  const usable = W - 2 * M;
  const pages: string[] = [];
  let ops: string[] = [];
  let y = H - M;
  const text = (s: string, x: number, size: number, bold = false) =>
    ops.push(pt.draw(s, x, y - size, size, bold));
  const centre = (s: string, size: number, bold = false) => text(s, (W - pt.width(s, size, bold)) / 2, size, bold);
  const newPage = () => {
    pages.push(ops.join('\n'));
    ops = [];
    y = H - M;
  };

  const inst = l.institutionName;
  centre(inst, 16, true);
  y -= 26;
  ops.push(`0.8 w ${M} ${y.toFixed(2)} m ${W - M} ${y.toFixed(2)} l S`);
  y -= 16;
  text(`Ref. No. ${l.number}`, M, 10);
  const date = `Date: ${longDate(l.issuedOn)}`;
  text(date, W - M - pt.width(date, 10), 10);
  y -= 40;
  for (const line of wrap(l.title, usable, 14, pt)) {
    centre(line, 14, true);
    y -= 20;
  }
  y -= 16;
  for (const line of wrap(l.body, usable, 11, pt)) {
    if (y < M + 90) newPage();
    if (line) text(line, M, 11);
    y -= 17;
  }
  if (y < M + (l.verify ? 200 : 100)) newPage();
  y -= 40;
  const sigX = W - M - Math.max(pt.width(`For ${l.institutionName}`, 11, true), pt.width(l.signatory, 11));
  text(`For ${l.institutionName}`, sigX, 11, true);
  y -= 56;
  text(l.signatory, sigX, 11);
  if (l.verify) {
    ops.push(qrOps(l.verify.url, M, M - 10, 72));
    const at = M + 84;
    ops.push(pt.draw('Check that this is genuine', at, M + 46, 9, true));
    ops.push(pt.draw(`Scan the code, or open ${l.verify.url.split('?')[0]}`, at, M + 32, 8));
    ops.push(pt.draw(`and enter the reference above with check code ${l.verify.code}.`, at, M + 20, 8));
  }
  pages.push(ops.join('\n'));
  const footer = `Issued electronically on ${longDate(l.issuedOn)} under reference ${l.number}.`;
  return assemble(
    pages.map((p) => `${p}\n${pt.draw(footer, M, M - 24, 8)}`),
    W,
    H,
    [],
    pt,
  );
}
