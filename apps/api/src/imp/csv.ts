import { type Cell, SpreadsheetError, type Workbook } from './xlsx';

/**
 * CSV for imports: the main sheet of a template saved as "CSV UTF-8" by Excel, LibreOffice or
 * Google Sheets. Commas, semicolons (Excel in many European locales) and tabs are all accepted as
 * separators; the one used is read off the header row.
 */
const LIMITS = { rows: 10001, cols: 200 };

/** Reads UTF-8 CSV into a one-sheet workbook named `sheet`, so it goes through the same checks as an .xlsx. */
export function readCsv(b: Buffer, sheet: string): Workbook {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    throw new SpreadsheetError('The CSV file is not UTF-8; save it as "CSV UTF-8"');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\u0000')) throw new SpreadsheetError('This is not a CSV file');
  const sep = separator(text);
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let field = '';
  let quoted = false;
  const endField = () => {
    if (row.length < LIMITS.cols) row.push(cell(field, quoted));
    field = '';
    quoted = false;
  };
  const endRow = () => {
    endField();
    if (rows.length >= LIMITS.rows) throw new SpreadsheetError('The sheet has more than 10,000 rows');
    rows.push(row.length === 1 && row[0] === null ? [] : row);
    row = [];
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' && field === '' && !quoted) {
      // A quoted field: "" is a quote inside it.
      let j = i + 1;
      let value = '';
      for (;;) {
        const q = text.indexOf('"', j);
        if (q < 0) throw new SpreadsheetError(`A quoted value starting on row ${rows.length + 1} is never closed`);
        value += text.slice(j, q);
        if (text[q + 1] === '"') {
          value += '"';
          j = q + 2;
        } else {
          j = q + 1;
          break;
        }
      }
      field = value;
      quoted = true;
      i = j;
      // Anything between the closing quote and the separator is kept, as spreadsheets do.
      while (i < text.length && text[i] !== sep && text[i] !== '\n' && text[i] !== '\r') field += text[i++];
      continue;
    }
    if (c === sep) endField();
    else if (c === '\n' || c === '\r') {
      endRow();
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else field += c;
    i++;
  }
  if (field !== '' || quoted || row.length) endRow();
  return { sheets: [{ name: sheet, rows }] };
}

/** The separator that splits the header row the most, outside quotes. */
function separator(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const c of text) {
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (c === '\n' || c === '\r')) break;
    else if (!inQuotes && c in counts) counts[c]++;
  }
  return Object.entries(counts).reduce((best, e) => (e[1] > best[1] ? e : best), [',', 0] as [string, number])[0];
}

/** Blank is empty; a leading ' that kept a formula-like value as text (see writeCsv) is removed. */
function cell(s: string, quoted: boolean): Cell {
  const v = quoted ? s : s.trim();
  if (v.trim() === '') return null;
  return /^'[=+\-@]/.test(v) ? v.slice(1) : v;
}

const defuse = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s);
const quote = (s: string) => (/[",;\t\r\n]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s);

/** Writes rows as UTF-8 CSV with a byte-order mark, so Excel opens it with Indian scripts intact. */
export function writeCsv(rows: Cell[][]): Buffer {
  const lines = rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : quote(typeof c === 'string' ? defuse(c) : String(c)))).join(','));
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}
