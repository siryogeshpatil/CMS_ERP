import { assemble } from '../rpt/export';
import { PdfText } from '../rpt/pdf-text';
import type { PdfImage } from '../rpt/image';
import { longDate, qrOps, verifyUrl } from '../wfl/letter-pdf';

/** One card: a student's or a staff member's, with the photo already read. */
export interface IdentityCard {
  /** Printed under the college's name, such as "Student identity card". */
  kind: string;
  institution: string;
  name: string;
  /** The number the card is checked by: the enrolment number or the employee code. */
  reference: string;
  /** Up to four label and value lines beside the photo. */
  rows: [string, string][];
  verifyCode: string;
  /** How long it is valid, such as "valid while enrolled". */
  validity: string;
  photo: PdfImage | null;
}

/** A student's card, from what stu.identity_cards returns. */
export const studentCard = (c: { institution: string; name: string; enrolmentNo: string; programme: string; batch: string; dateOfBirth: string; verifyCode: string }, photo: PdfImage | null): IdentityCard => ({
  kind: 'Student identity card',
  institution: c.institution,
  name: c.name,
  reference: c.enrolmentNo,
  rows: [
    ['Enrolment no.', c.enrolmentNo],
    ['Programme', c.programme],
    ['Batch', c.batch],
    ['Date of birth', longDate(String(c.dateOfBirth).slice(0, 10))],
  ],
  verifyCode: c.verifyCode,
  validity: 'valid while enrolled',
  photo,
});

/** Credit-card sized (85.6 x 54 mm) cards, one per page, for a card printer or to cut out. */
export function identityCardsPdf(cards: IdentityCard[], verifyBase: string): Buffer {
  const W = 242.6;
  const H = 153;
  const images: PdfImage[] = [];
  const pt = new PdfText();
  const pages = cards.map((c) => {
    const ops: string[] = [];
    const text = (s: string, x: number, y: number, size: number, bold = false, width = W - x - 8) =>
      ops.push(pt.draw(pt.fit(s, width, size, bold), x, y, size, bold));
    // A navy band with the college's name.
    ops.push(`0.12 0.2 0.38 rg 0 ${H - 30} ${W} 30 re f 1 g`);
    const inst = pt.fit(c.institution, W - 16, 9, true);
    ops.push(pt.draw(inst, (W - pt.width(inst, 9, true)) / 2, H - 15, 9, true));
    const sub = c.kind;
    ops.push(pt.draw(sub, (W - pt.width(sub, 6.5)) / 2, H - 25, 6.5), '0 g');

    // The photo in a passport-sized box, or an empty box to paste one in.
    const box = { x: 10, y: 40, w: 52, h: 66 };
    ops.push(`0.5 w ${box.x} ${box.y} ${box.w} ${box.h} re S`);
    if (c.photo) {
      images.push(c.photo);
      const s = Math.min(box.w / c.photo.width, box.h / c.photo.height);
      const w = c.photo.width * s;
      const h = c.photo.height * s;
      ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${(box.x + (box.w - w) / 2).toFixed(2)} ${(box.y + (box.h - h) / 2).toFixed(2)} cm /Im${images.length} Do Q`);
    } else {
      text('Photo', box.x + 16, box.y + 30, 6.5, false, box.w);
    }

    const x = 70;
    text(c.name, x, 104, 9, true);
    let y = 92;
    for (const [k, v] of c.rows.slice(0, 4)) {
      text(k, x, y, 6, true, 48);
      text(v, x + 50, y, 6.5, false, W - 8 - (x + 50));
      y -= 10;
    }

    const url = verifyUrl(verifyBase, c.reference, c.verifyCode);
    ops.push(qrOps(url, W - 8 - 46, 8, 46));
    text(`Check code ${c.verifyCode}`, 10, 26, 5.5, true, W - 70);
    text(`Scan the code or open ${url.split('?')[0]}; ${c.validity}.`, 10, 18, 5, false, W - 70);
    text('If found, please return it to the college office.', 10, 10, 5, false, W - 70);
    return ops.join('\n');
  });
  return assemble(pages, W, H, images, pt);
}
