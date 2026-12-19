import { inflateRawSync } from 'node:zlib';
import { colName, xml, zip } from '../rpt/export';

/** A spreadsheet's cells as text, numbers or booleans, by sheet name; rows and columns from 0. */
export type Cell = string | number | boolean | null;
export interface Workbook {
  sheets: { name: string; rows: Cell[][] }[];
}

export class SpreadsheetError extends Error {}

const LIMITS = { entries: 2000, uncompressed: 60 * 1024 * 1024, rows: 10001, cols: 200 };

/** Reads a zip's entries from its central directory, refusing archives that would unpack too large. */
function unzip(b: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new SpreadsheetError('This is not an Excel (.xlsx) file');
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (count > LIMITS.entries) throw new SpreadsheetError('The file has too many parts');
  const out = new Map<string, Buffer>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new SpreadsheetError('The file is damaged');
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const usize = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    total += usize;
    if (total > LIMITS.uncompressed) throw new SpreadsheetError('The file unpacks to more than 60 MB');
    if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw new SpreadsheetError('The file is damaged');
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(start, start + csize);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) }));
    else throw new SpreadsheetError('The file uses a compression Excel does not');
  }
  return out;
}

const unescape = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)),
  );
/** The text of all <t> runs inside a string item. */
const runs = (s: string) => [...s.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => unescape(m[1] ?? '')).join('');
const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/**
 * Reads an .xlsx workbook: every sheet's values (formulas give their last calculated value).
 * Macro-enabled workbooks are refused.
 */
export function readXlsx(b: Buffer): Workbook {
  try {
    return read(b);
  } catch (e) {
    if (e instanceof SpreadsheetError) throw e;
    throw new SpreadsheetError('The file is damaged or is not an Excel (.xlsx) file');
  }
}

function read(b: Buffer): Workbook {
  const files = unzip(b);
  const types = files.get('[Content_Types].xml')?.toString('utf8') ?? '';
  if (files.has('xl/vbaProject.bin') || /macroEnabled/i.test(types)) throw new SpreadsheetError('Workbooks with macros (.xlsm) are not accepted');
  const wb = files.get('xl/workbook.xml')?.toString('utf8');
  const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
  if (!wb || !rels) throw new SpreadsheetError('This is not an Excel (.xlsx) file');
  const shared = [...(files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1]));
  const targets = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const sheets: Workbook['sheets'] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescape(attr(m[0], 'name') ?? '');
    const target = targets.get(attr(m[0], 'r:id'));
    if (!target) continue;
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const sx = files.get(path)?.toString('utf8');
    if (sx === undefined) continue;
    const rows: Cell[][] = [];
    for (const row of sx.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
      const r = Number(attr(row[1] ?? row[3] ?? '', 'r') ?? rows.length + 1) - 1;
      if (r >= LIMITS.rows) throw new SpreadsheetError('The sheet has more than 10,000 rows');
      const cells: Cell[] = [];
      for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const at = c[1];
        const i = colIndex(attr(at, 'r') ?? colName(cells.length));
        if (i >= LIMITS.cols) continue;
        const t = attr(at, 't');
        const body = c[2] ?? '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value: Cell = null;
        if (t === 's') value = v === undefined ? null : (shared[Number(v)] ?? null);
        else if (t === 'inlineStr') value = runs(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
        else if (t === 'str') value = v === undefined ? null : unescape(v);
        else if (t === 'b') value = v === '1';
        else if (t === 'e') value = null;
        else if (v !== undefined && v !== '') value = Number(v);
        cells[i] = value;
      }
      rows[r] = Array.from(cells, (x) => x ?? null);
    }
    sheets.push({ name, rows: Array.from(rows, (x) => x ?? []) });
  }
  return { sheets };
}

export interface SheetSpec {
  name: string;
  rows: Cell[][];
  hidden?: boolean;
  /** Bold first row, frozen below it. */
  header?: boolean;
  widths?: number[];
  /** Drop-down lists: a column (from 0) and its allowed values, for rows 2 to maxRow. */
  lists?: { col: number; values: string[] }[];
  maxRow?: number;
}

/** Writes a workbook of several sheets (hidden ones too), with drop-down lists where given. */
export function writeWorkbook(sheets: SheetSpec[]): Buffer {
  const files: { name: string; data: Buffer }[] = [];
  const sheetXml = (s: SheetSpec) => {
    const rows = s.rows
      .map((row, r) => {
        const cells = row
          .map((v, c) => {
            const ref = `${colName(c)}${r + 1}`;
            const style = s.header && r === 0 ? ' s="1"' : '';
            if (v === null || v === undefined || v === '') return style ? `<c r="${ref}"${style}/>` : '';
            if (typeof v === 'number') return `<c r="${ref}"${style}><v>${v}</v></c>`;
            if (typeof v === 'boolean') return `<c r="${ref}" t="b"${style}><v>${v ? 1 : 0}</v></c>`;
            return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
          })
          .join('');
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join('');
    const last = s.maxRow ?? Math.max(s.rows.length, 2);
    const lists = (s.lists ?? []).filter((l) => l.values.length);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${s.header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''}
${s.widths?.length ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : ''}
<sheetData>${rows}</sheetData>
${
  lists.length
    ? `<dataValidations count="${lists.length}">${lists
        .map(
          (l) =>
            `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${colName(l.col)}2:${colName(l.col)}${last}"><formula1>"${xml(l.values.join(','))}"</formula1></dataValidation>`,
        )
        .join('')}</dataValidations>`
    : ''
}
</worksheet>`;
  };
  sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(sheetXml(s), 'utf8') }));
  const overrides = sheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');
  return zip([
    {
      name: '[Content_Types].xml',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((s, i) => `<sheet name="${xml(s.name.slice(0, 31))}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    },
    ...files,
    {
      name: 'xl/styles.xml',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`),
    },
  ]);
}
