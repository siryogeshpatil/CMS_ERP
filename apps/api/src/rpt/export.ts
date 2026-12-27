import type { PdfImage } from './image';
/**
 * RPT-01 exports: CSV, Excel (.xlsx) and PDF, written here without third-party libraries so the
 * output is predictable and the dependency tree stays small.
 */
import { deflateRawSync } from 'node:zlib';
import type { Column } from './catalogue';
import type { Chart } from './charts';

export interface Table {
  title: string;
  /** Lines under the title: the filters used, who ran it and when. */
  subtitle: string[];
  columns: Column[];
  rows: Record<string, unknown>[];
  /** Charts: drawn on pages after the table in a PDF, and on a Charts sheet in Excel. */
  charts?: Chart[];
}

// ------------------------------------------------------------------ values

const isoDate = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

/** The value as a display string, the same in every format. */
export function text(c: Column, v: unknown): string {
  if (v === null || v === undefined) return '';
  switch (c.type) {
    case 'date':
      return isoDate(v) ?? '';
    case 'money':
      return Number(v).toFixed(2);
    case 'percent':
      return `${Number(v)}%`;
    case 'number':
      return String(Number(v));
    default:
      return String(v);
  }
}

// ------------------------------------------------------------------ CSV

/** A cell a spreadsheet would read as a formula is prefixed with ' so it stays text. */
const defuse = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
const csvCell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

export function toCsv(t: Table): Buffer {
  const lines = [t.columns.map((c) => csvCell(c.label)).join(',')];
  for (const r of t.rows) {
    lines.push(
      t.columns
        .map((c) => {
          const v = r[c.key];
          const s = c.type === 'percent' ? (v === null || v === undefined ? '' : String(Number(v))) : text(c, v);
          return csvCell(c.type === 'text' ? defuse(s) : s);
        })
        .join(','),
    );
  }
  // A byte-order mark so Excel opens it as UTF-8.
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

// ------------------------------------------------------------------ XLSX

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip archive of deflated entries (enough for an .xlsx). */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const packed = deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(0, 12);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(f.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += local.length + name.length + packed.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBuf, end]);
}

export const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Days since 1899-12-30, as Excel stores dates. */
const serial = (iso: string) => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000;

export function toXlsx(t: Table): Buffer {
  // Styles: 0 normal, 1 bold, 2 date, 3 money (2 dp), 4 percent shown as a number with 2 dp.
  const styleOf: Record<string, number> = { date: 2, money: 3, percent: 4 };
  const rows: string[] = [];
  let r = 1;
  const cellText = (ref: string, s: string, style = 0) =>
    `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(s)}</t></is></c>`;
  rows.push(`<row r="${r}">${cellText('A1', t.title, 1)}</row>`);
  for (const line of t.subtitle) {
    r++;
    rows.push(`<row r="${r}">${cellText(`A${r}`, line)}</row>`);
  }
  r += 2;
  const headerRow = r;
  rows.push(`<row r="${r}">${t.columns.map((c, i) => cellText(`${colName(i)}${r}`, c.label, 1)).join('')}</row>`);
  for (const row of t.rows) {
    r++;
    const cells = t.columns.map((c, i) => {
      const ref = `${colName(i)}${r}`;
      const v = row[c.key];
      if (v === null || v === undefined || v === '') return '';
      if (c.type === 'date') {
        const d = isoDate(v);
        return d ? `<c r="${ref}" s="2"><v>${serial(d)}</v></c>` : '';
      }
      if (c.type === 'number' || c.type === 'money' || c.type === 'percent') {
        const n = Number(v);
        return Number.isFinite(n) ? `<c r="${ref}"${styleOf[c.type] ? ` s="${styleOf[c.type]}"` : ''}><v>${n}</v></c>` : '';
      }
      return cellText(ref, String(v));
    });
    rows.push(`<row r="${r}">${cells.join('')}</row>`);
  }
  const widths = t.columns.map((c) => Math.min(60, Math.max(c.label.length, ...t.rows.slice(0, 500).map((x) => text(c, x[c.key]).length)) + 2));
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
${t.rows.length ? `<autoFilter ref="A${headerRow}:${colName(t.columns.length - 1)}${headerRow + t.rows.length}"/>` : ''}
</worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="dd mmm yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
</styleSheet>`;
  const sheetName = xml(t.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  const charts = (t.charts ?? []).filter((c) => c.bars.length);
  const chartSheet = sheetName.toLowerCase() === 'charts' ? 'Bar charts' : 'Charts';
  const extra = charts.length ? chartParts(charts, chartSheet) : null;
  return zip([
    {
      name: '[Content_Types].xml',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${extra?.types ?? ''}</Types>`),
    },
    {
      name: '_rels/.rels',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/>${extra ? `<sheet name="${chartSheet}" sheetId="2" r:id="rId3"/>` : ''}</sheets>${t.rows.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replaceAll("'", "''")}'!$A$${headerRow}:$${colName(t.columns.length - 1)}$${headerRow + t.rows.length}</definedName></definedNames>` : ''}</workbook>`),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${extra ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' : ''}</Relationships>`),
    },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(styles, 'utf8') },
    ...(extra?.files ?? []),
  ]);
}

const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** Rows each chart takes on the Charts sheet: its table or its picture, whichever is taller, and a gap. */
const chartRows = (c: Chart) => Math.max(c.bars.length + 3, 18) + 2;
const chartFormat = (c: Chart) => (c.valueType === 'money' ? '#,##0.00' : c.valueType === 'percent' ? '0.##"%"' : '#,##0.##');

/**
 * The Charts sheet of an Excel report: for each chart, its numbers as a small table (title, unit,
 * one row a bar) and beside it a native Excel bar chart drawn from those cells, so the figures stay
 * checkable and the chart follows if someone edits them.
 */
function chartParts(charts: Chart[], sheetName: string) {
  const rows: string[] = [];
  const anchors: string[] = [];
  const files: { name: string; data: Buffer }[] = [];
  const ref = (col: string, a: number, b?: number) => `'${sheetName}'!$${col}$${a}${b === undefined ? '' : `:$${col}$${b}`}`;
  const txt = (r: string, v: string, bold = false) => `<c r="${r}" t="inlineStr"${bold ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const strCache = (vals: string[]) =>
    `<c:strCache><c:ptCount val="${vals.length}"/>${vals.map((v, k) => `<c:pt idx="${k}"><c:v>${xml(v)}</c:v></c:pt>`).join('')}</c:strCache>`;
  let top = 1;
  charts.forEach((c, i) => {
    const unit = c.unit.charAt(0).toUpperCase() + c.unit.slice(1);
    const fmt = xml(chartFormat(c));
    rows.push(`<row r="${top}">${txt(`A${top}`, c.title, true)}</row>`);
    rows.push(`<row r="${top + 1}">${txt(`A${top + 1}`, 'Group', true)}${txt(`B${top + 1}`, unit, true)}</row>`);
    const first = top + 2;
    c.bars.forEach((b, j) => {
      const r = first + j;
      rows.push(`<row r="${r}">${txt(`A${r}`, b.label)}<c r="B${r}"${c.valueType === 'money' ? ' s="3"' : ''}><v>${b.value}</v></c></row>`);
    });
    const last = first + c.bars.length - 1;
    const chart =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
      `<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:roundedCorners val="0"/><c:chart>` +
      `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1200" b="1"/></a:pPr><a:r><a:rPr lang="en-IN" sz="1200" b="1"/><a:t>${xml(c.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` +
      `<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="bar"/><c:grouping val="clustered"/><c:varyColors val="0"/>` +
      `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>${ref('B', top + 1)}</c:f>${strCache([unit])}</c:strRef></c:tx>` +
      `<c:spPr><a:solidFill><a:srgbClr val="2B5DB5"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>` +
      `<c:dLbls><c:numFmt formatCode="${fmt}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>` +
      `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900"/></a:pPr><a:endParaRPr lang="en-IN"/></a:p></c:txPr>` +
      `<c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>` +
      `<c:cat><c:strRef><c:f>${ref('A', first, last)}</c:f>${strCache(c.bars.map((b) => b.label))}</c:strRef></c:cat>` +
      `<c:val><c:numRef><c:f>${ref('B', first, last)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${c.bars.length}"/>` +
      `${c.bars.map((b, k) => `<c:pt idx="${k}"><c:v>${b.value}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val>` +
      `</c:ser><c:gapWidth val="60"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart>` +
      // Bars top to bottom in the table's order, with the value axis along the bottom.
      `<c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="maxMin"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:numFmt formatCode="General" sourceLinked="0"/>` +
      `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:ln></c:spPr>` +
      `<c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
      `<c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>` +
      `<c:majorGridlines><c:spPr><a:ln w="3175"><a:solidFill><a:srgbClr val="E5E5E5"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="${c.valueType === 'money' ? '#,##0' : fmt}" sourceLinked="0"/>` +
      `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>` +
      `<c:crossAx val="1001"/><c:crosses val="max"/><c:crossBetween val="between"/></c:valAx>` +
      `</c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
    files.push({ name: `xl/charts/chart${i + 1}.xml`, data: Buffer.from(chart, 'utf8') });
    anchors.push(
      `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:to><xdr:col>11</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top - 1 + chartRows(c) - 2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}" descr="${xml(`Bar chart: ${c.title}, in ${c.unit}. The numbers are in columns A and B beside it.`)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
        `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" xmlns:r="${NS_R}" r:id="rId${i + 1}"/></a:graphicData></a:graphic>` +
        `</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
    );
    top += chartRows(c);
  });
  const width = Math.min(50, Math.max(10, ...charts.flatMap((c) => c.bars.map((b) => b.label.length))) + 2);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  files.push(
    {
      name: 'xl/worksheets/sheet2.xml',
      data: Buffer.from(
        `${head}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_R}"><cols><col min="1" max="1" width="${width}" customWidth="1"/><col min="2" max="2" width="18" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData><drawing r:id="rId1"/></worksheet>`,
        'utf8',
      ),
    },
    {
      name: 'xl/worksheets/_rels/sheet2.xml.rels',
      data: Buffer.from(`${head}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${NS_R}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`),
    },
    {
      name: 'xl/drawings/drawing1.xml',
      data: Buffer.from(`${head}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS_A}">${anchors.join('')}</xdr:wsDr>`, 'utf8'),
    },
    {
      name: 'xl/drawings/_rels/drawing1.xml.rels',
      data: Buffer.from(
        `${head}<Relationships xmlns="${RELS}">${charts.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_R}/chart" Target="../charts/chart${i + 1}.xml"/>`).join('')}</Relationships>`,
      ),
    },
  );
  const types =
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' +
    charts.map((_, i) => `<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('');
  return { files, types };
}

// ------------------------------------------------------------------ PDF

// Glyph widths (per 1000 em) of the standard Helvetica fonts for characters 32 to 126.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584,
  556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278,
  469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260,
  334, 584,
];
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584,
  611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333,
  584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280,
  389, 584,
];

/** Text the standard PDF fonts can show (WinAnsi): the rupee sign becomes "Rs", other characters outside Latin-1 become "?". */
export function winAnsi(s: string): string {
  return s
    .normalize('NFC')
    .replaceAll('₹', 'Rs ')
    .replaceAll('’', "'")
    .replaceAll('‘', "'")
    .replaceAll('“', '"')
    .replaceAll('”', '"')
    .replaceAll('–', '-')
    .replaceAll('—', '-')
    .replaceAll('…', '...')
    .replace(/[^\u0020-\u007E\u00A0-\u00FF]/g, '?');
}

export const widthOf = (s: string, size: number, bold = false) => {
  const w = bold ? HELV_BOLD : HELV;
  let total = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    total += c >= 32 && c <= 126 ? w[c - 32] : 556;
  }
  return (total * size) / 1000;
};

export function fit(s: string, width: number, size: number, bold = false): string {
  if (widthOf(s, size, bold) <= width) return s;
  let out = s;
  while (out.length > 1 && widthOf(`${out}...`, size, bold) > width) out = out.slice(0, -1);
  return `${out}...`;
}

export const pdfString = (s: string) => `(${s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')})`;

/** A landscape A4 table: title, filters, a repeated header row, and page numbers. */
export function toPdf(t: Table): Buffer {
  const W = 842;
  const H = 595;
  const M = 36;
  const size = 8;
  const lineH = 12;
  const usable = W - 2 * M;
  const cells = t.rows.map((r) => t.columns.map((c) => winAnsi(text(c, r[c.key]))));
  const labels = t.columns.map((c) => winAnsi(c.label));
  // Column widths: by the widest content (sampled), shrunk to fit the page.
  const natural = t.columns.map((_, i) => Math.max(widthOf(labels[i], size, true), ...cells.slice(0, 300).map((r) => widthOf(r[i], size))) + 8);
  const sum = natural.reduce((a, b) => a + b, 0);
  const widths = sum <= usable ? natural : natural.map((w) => Math.max(30, (w * usable) / sum));
  const right = t.columns.map((c) => c.type !== 'text' && c.type !== 'date');

  const pages: string[] = [];
  const top = H - M;
  const headerLines = [winAnsi(t.title), ...t.subtitle.map(winAnsi)];
  let ops: string[] = [];
  let y = 0;
  const startPage = (first: boolean) => {
    ops = [];
    y = top;
    if (first) {
      ops.push(`BT /F2 14 Tf ${M} ${y - 14} Td ${pdfString(fit(headerLines[0], usable, 14, true))} Tj ET`);
      y -= 24;
      for (const l of headerLines.slice(1)) {
        ops.push(`BT /F1 9 Tf ${M} ${y - 9} Td ${pdfString(fit(l, usable, 9))} Tj ET`);
        y -= 13;
      }
      y -= 6;
    }
    // Header row with a rule under it.
    let x = M;
    for (let i = 0; i < labels.length; i++) {
      const s = fit(labels[i], widths[i] - 6, size, true);
      const tx = right[i] ? x + widths[i] - 3 - widthOf(s, size, true) : x + 3;
      ops.push(`BT /F2 ${size} Tf ${tx.toFixed(2)} ${(y - size - 2).toFixed(2)} Td ${pdfString(s)} Tj ET`);
      x += widths[i];
    }
    y -= lineH + 2;
    ops.push(`0.5 w ${M} ${y.toFixed(2)} m ${(M + widths.reduce((a, b) => a + b, 0)).toFixed(2)} ${y.toFixed(2)} l S`);
    y -= 2;
  };
  startPage(true);
  if (!cells.length) ops.push(`BT /F1 9 Tf ${M} ${(y - 12).toFixed(2)} Td ${pdfString('No rows match these filters.')} Tj ET`);
  for (const row of cells) {
    if (y - lineH < M + 16) {
      pages.push(ops.join('\n'));
      startPage(false);
    }
    let x = M;
    for (let i = 0; i < row.length; i++) {
      const s = fit(row[i], widths[i] - 6, size);
      const tx = right[i] ? x + widths[i] - 3 - widthOf(s, size) : x + 3;
      if (s) ops.push(`BT /F1 ${size} Tf ${tx.toFixed(2)} ${(y - size - 1).toFixed(2)} Td ${pdfString(s)} Tj ET`);
      x += widths[i];
    }
    y -= lineH;
  }
  pages.push(ops.join('\n'));
  pages.push(...chartPages(t.charts ?? [], W, H, M));

  return assemble(
    pages.map((body, i) => `${body}\nBT /F1 8 Tf ${W - M - 60} ${M - 12} Td ${pdfString(`Page ${i + 1} of ${pages.length}`)} Tj ET`),
    W,
    H,
  );
}

const chartValue = (c: Chart, v: number) =>
  c.valueType === 'money' ? `Rs ${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : c.valueType === 'percent' ? `${v}%` : v.toLocaleString('en-IN');

/** Horizontal bar charts, one under another, in the brand blue, each bar labelled with its value. */
function chartPages(charts: Chart[], W: number, H: number, M: number): string[] {
  const pages: string[] = [];
  let ops: string[] = [];
  let y = H - M;
  const labelW = 170;
  const barMax = W - 2 * M - labelW - 90;
  for (const c of charts.filter((x) => x.bars.length)) {
    const need = 34 + c.bars.length * 16;
    if (ops.length && y - need < M + 16) {
      pages.push(ops.join('\n'));
      ops = [];
      y = H - M;
    }
    ops.push(`BT /F2 11 Tf ${M} ${(y - 11).toFixed(2)} Td ${pdfString(fit(winAnsi(c.title), W - 2 * M, 11, true))} Tj ET`);
    ops.push(`BT /F1 8 Tf ${M} ${(y - 24).toFixed(2)} Td ${pdfString(fit(winAnsi(c.unit), W - 2 * M, 8))} Tj ET`);
    y -= 34;
    const max = Math.max(...c.bars.map((b) => b.value), 0) || 1;
    for (const b of c.bars) {
      const w = Math.max(b.value > 0 ? 1 : 0, (b.value / max) * barMax);
      ops.push(`BT /F1 8 Tf ${M} ${(y - 9).toFixed(2)} Td ${pdfString(fit(winAnsi(b.label), labelW - 8, 8))} Tj ET`);
      if (w > 0) ops.push(`0.169 0.365 0.71 rg ${M + labelW} ${(y - 11).toFixed(2)} ${w.toFixed(2)} 11 re f 0 g`);
      ops.push(`BT /F1 8 Tf ${(M + labelW + w + 4).toFixed(2)} ${(y - 9).toFixed(2)} Td ${pdfString(chartValue(c, b.value))} Tj ET`);
      y -= 16;
    }
    y -= 14;
  }
  if (ops.length) pages.push(ops.join('\n'));
  return pages;
}

/** Writes a PDF of pages of content streams in Helvetica (/F1) and Helvetica-Bold (/F2). */
export function assemble(pages: string[], W: number, H: number, images: PdfImage[] = []): Buffer {
  // 1 catalog, 2 pages, 3 font, 4 bold font, then a page and its content per page.
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  // Images come after the pages, and every page may draw them as /Im1, /Im2 and so on.
  const imageIds = images.map((_, i) => 5 + pages.length * 2 + i);
  const xobjects = images.length ? ` /XObject << ${imageIds.map((id, i) => `/Im${i + 1} ${id} 0 R`).join(' ')} >>` : '';
  images.forEach((img, i) => {
    objects[imageIds[i]] =
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ${img.dict} /Length ${img.data.length} >>\nstream\n${img.data.toString('latin1')}\nendstream`;
  });
  pages.forEach((content, i) => {
    objects[pageIds[i]] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects} >> /Contents ${pageIds[i] + 1} 0 R >>`;
    objects[pageIds[i] + 1] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
  });
  let out = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, 'latin1');
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
