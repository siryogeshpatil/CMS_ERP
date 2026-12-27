import { assemble, pdfString, widthOf, winAnsi } from '../rpt/export';
import type { PdfImage } from '../rpt/image';
import { longDate, qrOps, wrap } from '../wfl/letter-pdf';

export interface HallTicket {
  institutionName: string;
  sessionName: string;
  number: string;
  name: string;
  enrolmentNo: string;
  programme: string;
  batch: string;
  instructions: string;
  /** Where an invigilator checks it online, and its check code; printed with a QR code. */
  verify?: { url: string; code: string };
  /** The student's verified photo, printed beside the details. */
  photo?: PdfImage | null;
  papers: { date: string; startsAt: string; endsAt: string; subjectCode: string; subjectName: string; room: string | null; seat: number | null }[];
}

/** A portrait A4 hall ticket: who, the papers with their room and seat, and the instructions. */
export function hallTicketPdf(h: HallTicket): Buffer {
  const W = 595;
  const H = 842;
  const M = 48;
  const pages: string[] = [];
  let ops: string[] = [];
  let y = H - M;
  const text = (s: string, x: number, size: number, bold = false) =>
    ops.push(`BT /F${bold ? 2 : 1} ${size} Tf ${x.toFixed(2)} ${(y - size).toFixed(2)} Td ${pdfString(winAnsi(s))} Tj ET`);
  const centre = (s: string, size: number, bold = false) => text(s, (W - widthOf(winAnsi(s), size, bold)) / 2, size, bold);
  const rule = () => ops.push(`0.6 w ${M} ${y.toFixed(2)} m ${W - M} ${y.toFixed(2)} l S`);
  const newPage = () => {
    pages.push(ops.join('\n'));
    ops = [];
    y = H - M;
  };

  centre(h.institutionName, 15, true);
  y -= 22;
  centre(`Hall ticket: ${h.sessionName}`, 12, true);
  y -= 22;
  rule();
  y -= 14;
  if (h.verify) {
    const QR = 72;
    ops.push(qrOps(h.verify.url, W - M - QR, y - QR, QR));
    const label = winAnsi(`Check code ${h.verify.code}`);
    ops.push(`BT /F1 7 Tf ${(W - M - QR + (QR - widthOf(label, 7)) / 2).toFixed(2)} ${(y - QR - 10).toFixed(2)} Td ${pdfString(label)} Tj ET`);
  }
  if (h.photo) {
    // Fit the photo in a passport-sized box left of the QR code, keeping its shape.
    const boxW = 60;
    const boxH = 76;
    const scale = Math.min(boxW / h.photo.width, boxH / h.photo.height);
    const w = h.photo.width * scale;
    const ph = h.photo.height * scale;
    const right = W - M - (h.verify ? 72 + 14 : 0);
    const x = right - boxW + (boxW - w) / 2;
    const top = y - (boxH - ph) / 2;
    ops.push(`0.5 w ${(right - boxW - 1).toFixed(2)} ${(y - boxH - 1).toFixed(2)} ${boxW + 2} ${boxH + 2} re S`);
    ops.push(`q ${w.toFixed(2)} 0 0 ${ph.toFixed(2)} ${x.toFixed(2)} ${(top - ph).toFixed(2)} cm /Im1 Do Q`);
  }
  const pairs: [string, string][] = [
    ['Hall ticket no.', h.number],
    ['Name', h.name],
    ['Enrolment no.', h.enrolmentNo],
    ['Programme', h.programme],
    ['Batch', h.batch],
  ];
  for (const [k, v] of pairs) {
    text(k, M, 10, true);
    text(v, M + 110, 10);
    y -= 16;
  }
  y -= 8;
  rule();
  y -= 16;

  const cols = [
    { label: 'Date', x: M, w: 90 },
    { label: 'Time', x: M + 92, w: 72 },
    { label: 'Subject', x: M + 166, w: 220 },
    { label: 'Room', x: M + 390, w: 70 },
    { label: 'Seat', x: M + 462, w: 40 },
  ];
  const header = () => {
    for (const c of cols) text(c.label, c.x, 9, true);
    y -= 14;
  };
  header();
  for (const p of h.papers) {
    if (y < M + 80) {
      newPage();
      header();
    }
    const subject = wrap(winAnsi(`${p.subjectCode} ${p.subjectName}`), cols[2].w, 9);
    text(longDate(p.date), cols[0].x, 9);
    text(`${p.startsAt} to ${p.endsAt}`, cols[1].x, 9);
    text(p.room ?? 'To be told', cols[3].x, 9);
    text(p.seat === null ? '' : String(p.seat), cols[4].x, 9);
    for (const line of subject) {
      text(line, cols[2].x, 9);
      y -= 12;
    }
    y -= 4;
  }
  if (h.instructions.trim()) {
    y -= 10;
    if (y < M + 80) newPage();
    text('Instructions', M, 10, true);
    y -= 15;
    for (const line of wrap(h.instructions.split(/\r?\n/).map(winAnsi).join('\n'), W - 2 * M, 9)) {
      if (y < M + 70) newPage();
      if (line) text(line, M, 9);
      y -= 12;
    }
  }
  if (y < M + 70) newPage();
  y = M + 50;
  text('Signature of the candidate', M, 9);
  const right = 'Controller of Examinations';
  text(right, W - M - widthOf(right, 9), 9);
  pages.push(ops.join('\n'));
  const footer = winAnsi(
    `Hall ticket ${h.number}. Bring it to every paper with your college identity card.${h.verify ? ` Check it at ${h.verify.url.split('?')[0]} with check code ${h.verify.code}.` : ''}`,
  );
  return assemble(
    pages.map((p) => `${p}\nBT /F1 8 Tf ${M} ${M - 20} Td ${pdfString(footer)} Tj ET`),
    W,
    H,
    h.photo ? [h.photo] : [],
  );
}
