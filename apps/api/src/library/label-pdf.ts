import { assemble } from '../rpt/export';
import { PdfText } from '../rpt/pdf-text';
import { barcodeOps } from './code128';

export interface CopyLabel {
  accessionNo: string;
  title: string;
  callNumber: string | null;
  institution: string;
}

/** A label sheet layout, in millimetres, on an A4 or US Letter page. */
export interface Sheet {
  page: 'a4' | 'letter';
  columns: number;
  rows: number;
  labelWidth: number;
  labelHeight: number;
  top: number;
  left: number;
  gapX: number;
  gapY: number;
}

/** Page sizes in millimetres. */
export const PAGES = { a4: { width: 210, height: 297 }, letter: { width: 215.9, height: 279.4 } } as const;

/** The common A4 sheet of 24 labels, 63.5 x 33.9 mm in 3 columns and 8 rows. */
export const A4_24: Sheet = { page: 'a4', columns: 3, rows: 8, labelWidth: 63.5, labelHeight: 33.9, top: 12.9, left: 7.2, gapX: 2.5, gapY: 0 };

/** Common ready-made sheets; any other is given by its measurements. */
export const SHEETS: Record<string, { name: string; sheet: Sheet }> = {
  'a4-21': { name: 'A4, 21 labels (63.5 x 38.1 mm, 3 x 7)', sheet: { page: 'a4', columns: 3, rows: 7, labelWidth: 63.5, labelHeight: 38.1, top: 15.15, left: 7.2, gapX: 2.5, gapY: 0 } },
  'a4-24': { name: 'A4, 24 labels (63.5 x 33.9 mm, 3 x 8)', sheet: A4_24 },
  'a4-40': { name: 'A4, 40 labels (45.7 x 25.4 mm, 4 x 10)', sheet: { page: 'a4', columns: 4, rows: 10, labelWidth: 45.7, labelHeight: 25.4, top: 21.5, left: 9.85, gapX: 2.5, gapY: 0 } },
  'a4-65': { name: 'A4, 65 labels (38.1 x 21.2 mm, 5 x 13)', sheet: { page: 'a4', columns: 5, rows: 13, labelWidth: 38.1, labelHeight: 21.2, top: 10.7, left: 4.75, gapX: 2.5, gapY: 0 } },
  'letter-30': { name: 'US Letter, 30 labels (66.7 x 25.4 mm, 3 x 10)', sheet: { page: 'letter', columns: 3, rows: 10, labelWidth: 66.675, labelHeight: 25.4, top: 12.7, left: 4.7625, gapX: 3.175, gapY: 0 } },
};

/** Why a sheet's labels do not fit on its page, or null when they do. */
export function sheetProblem(s: Sheet): string | null {
  const p = PAGES[s.page];
  if (s.left + s.columns * s.labelWidth + (s.columns - 1) * s.gapX > p.width + 0.01) return 'the labels are wider than the page';
  if (s.top + s.rows * s.labelHeight + (s.rows - 1) * s.gapY > p.height + 0.01) return 'the labels are taller than the page';
  return null;
}

const MM = 72 / 25.4;
// A barcode must have a quiet zone of 10 modules on each side; leave a margin inside the label.
const QUIET = 4 * MM;

/**
 * Pages of copy labels, each with the institution, call number, title, a Code 128 barcode of the
 * accession number and the number in text. `skip` leaves that many labels blank on the first page, for a
 * sheet already partly used.
 */
export function copyLabelsPdf(labels: CopyLabel[], skip = 0, sheet: Sheet = A4_24): Buffer {
  const W = sheet.page === 'a4' ? 595.28 : 612;
  const H = sheet.page === 'a4' ? 841.89 : 792;
  const perPage = sheet.columns * sheet.rows;
  const slots = [...Array(skip).fill(null), ...labels] as (CopyLabel | null)[];
  const pages: string[] = [];
  const pt = new PdfText();
  for (let p = 0; p < slots.length; p += perPage) {
    const ops: string[] = [];
    slots.slice(p, p + perPage).forEach((l, i) => {
      if (!l) return;
      const col = i % sheet.columns;
      const row = Math.floor(i / sheet.columns);
      const x = (sheet.left + col * (sheet.labelWidth + sheet.gapX)) * MM;
      const top = H - (sheet.top + row * (sheet.labelHeight + sheet.gapY)) * MM;
      const w = sheet.labelWidth * MM;
      const h = sheet.labelHeight * MM;
      const inner = w - 2 * QUIET;
      const text = (s: string, y: number, size: number, bold = false) => {
        const t = pt.fit(s, inner, size, bold);
        ops.push(pt.draw(t, x + (w - pt.width(t, size, bold)) / 2, y, size, bold));
      };
      // Small labels (under 30 mm high) leave out the institution's name to keep the barcode tall enough to scan.
      const small = sheet.labelHeight < 30;
      if (!small) text(l.institution, top - 9, 6);
      text(l.callNumber ? `${l.callNumber}  ${l.title}` : l.title, top - (small ? 9 : 17), small ? 6 : 7, true);
      ops.push(barcodeOps(l.accessionNo, x + QUIET, top - h + 13, inner, h - (small ? 26 : 35)));
      text(l.accessionNo, top - h + (small ? 4 : 5), small ? 7 : 8, true);
    });
    pages.push(ops.join('\n'));
  }
  return assemble(pages, W, H, [], pt);
}
