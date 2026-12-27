import { assemble, fit, pdfString, widthOf, winAnsi } from '../rpt/export';
import { barcodeOps } from './code128';

export interface CopyLabel {
  accessionNo: string;
  title: string;
  callNumber: string | null;
  institution: string;
}

/** A label sheet layout, in millimetres. */
export interface Sheet {
  columns: number;
  rows: number;
  labelWidth: number;
  labelHeight: number;
  top: number;
  left: number;
  gapX: number;
  gapY: number;
}

/** The common A4 sheet of 24 labels, 63.5 x 33.9 mm in 3 columns and 8 rows. */
export const A4_24: Sheet = { columns: 3, rows: 8, labelWidth: 63.5, labelHeight: 33.9, top: 12.9, left: 7.2, gapX: 2.5, gapY: 0 };

const MM = 72 / 25.4;
// A barcode must have a quiet zone of 10 modules on each side; leave a margin inside the label.
const QUIET = 4 * MM;

/**
 * A4 pages of copy labels, each with the institution, call number, title, a Code 128 barcode of the
 * accession number and the number in text. `skip` leaves that many labels blank on the first page, for a
 * sheet already partly used.
 */
export function copyLabelsPdf(labels: CopyLabel[], skip = 0, sheet: Sheet = A4_24): Buffer {
  // A4.
  const W = 595.28;
  const H = 841.89;
  const perPage = sheet.columns * sheet.rows;
  const slots = [...Array(skip).fill(null), ...labels] as (CopyLabel | null)[];
  const pages: string[] = [];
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
        const t = fit(winAnsi(s), inner, size, bold);
        ops.push(`BT /F${bold ? 2 : 1} ${size} Tf ${(x + (w - widthOf(t, size, bold)) / 2).toFixed(2)} ${y.toFixed(2)} Td ${pdfString(t)} Tj ET`);
      };
      text(l.institution, top - 9, 6);
      text(l.callNumber ? `${l.callNumber}  ${l.title}` : l.title, top - 17, 7, true);
      ops.push(barcodeOps(l.accessionNo, x + QUIET, top - h + 13, inner, h - 35));
      text(l.accessionNo, top - h + 5, 8, true);
    });
    pages.push(ops.join('\n'));
  }
  return assemble(pages, W, H);
}
