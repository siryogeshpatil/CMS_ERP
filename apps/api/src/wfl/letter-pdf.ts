import QRCode from 'qrcode';
import { assemble, pdfString, widthOf, winAnsi } from '../rpt/export';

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
export function wrap(text: string, width: number, size: number): string[] {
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
      if (line && widthOf(next, size) > width) {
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
  const usable = W - 2 * M;
  const pages: string[] = [];
  let ops: string[] = [];
  let y = H - M;
  const text = (s: string, x: number, size: number, bold = false) =>
    ops.push(`BT /F${bold ? 2 : 1} ${size} Tf ${x.toFixed(2)} ${(y - size).toFixed(2)} Td ${pdfString(s)} Tj ET`);
  const centre = (s: string, size: number, bold = false) => text(s, (W - widthOf(s, size, bold)) / 2, size, bold);
  const newPage = () => {
    pages.push(ops.join('\n'));
    ops = [];
    y = H - M;
  };

  const inst = winAnsi(l.institutionName);
  centre(inst, 16, true);
  y -= 26;
  ops.push(`0.8 w ${M} ${y.toFixed(2)} m ${W - M} ${y.toFixed(2)} l S`);
  y -= 16;
  text(winAnsi(`Ref. No. ${l.number}`), M, 10);
  const date = winAnsi(`Date: ${longDate(l.issuedOn)}`);
  text(date, W - M - widthOf(date, 10), 10);
  y -= 40;
  for (const line of wrap(winAnsi(l.title), usable, 14)) {
    centre(line, 14, true);
    y -= 20;
  }
  y -= 16;
  for (const line of wrap(l.body.split(/\r?\n/).map(winAnsi).join('\n'), usable, 11)) {
    if (y < M + 90) newPage();
    if (line) text(line, M, 11);
    y -= 17;
  }
  if (y < M + (l.verify ? 200 : 100)) newPage();
  y -= 40;
  const sigX = W - M - Math.max(widthOf(winAnsi(`For ${l.institutionName}`), 11, true), widthOf(winAnsi(l.signatory), 11));
  text(winAnsi(`For ${l.institutionName}`), sigX, 11, true);
  y -= 56;
  text(winAnsi(l.signatory), sigX, 11);
  if (l.verify) {
    ops.push(qrOps(l.verify.url, M, M - 10, 72));
    const at = M + 84;
    ops.push(`BT /F2 9 Tf ${at} ${(M + 46).toFixed(2)} Td ${pdfString('Check that this is genuine')} Tj ET`);
    ops.push(`BT /F1 8 Tf ${at} ${(M + 32).toFixed(2)} Td ${pdfString(winAnsi(`Scan the code, or open ${l.verify.url.split('?')[0]}`))} Tj ET`);
    ops.push(`BT /F1 8 Tf ${at} ${(M + 20).toFixed(2)} Td ${pdfString(winAnsi(`and enter the reference above with check code ${l.verify.code}.`))} Tj ET`);
  }
  pages.push(ops.join('\n'));
  const footer = winAnsi(`Issued electronically on ${longDate(l.issuedOn)} under reference ${l.number}.`);
  return assemble(
    pages.map((p) => `${p}\nBT /F1 8 Tf ${M} ${M - 24} Td ${pdfString(footer)} Tj ET`),
    W,
    H,
  );
}
