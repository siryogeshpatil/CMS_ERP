/**
 * Text in the generated PDFs. Latin text uses the standard Helvetica fonts (/F1 and /F2), as before.
 * Text in the Indian scripts (Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada and
 * Malayalam) is shaped with HarfBuzz, so conjuncts, matras and reph come out right, and drawn in that
 * script's Noto Sans font (/F3 onwards), embedded in the file only when the document uses it, with a
 * ToUnicode map and ActualText so the text can be copied and searched. The fonts are under the SIL Open
 * Font License (assets/fonts/OFL.txt).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

// Widths (per 1000 em) of the standard Helvetica fonts for characters 32 to 126.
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
    .replace(/[\u200c\u200d]/g, '')
    .replace(/[^\u0020-\u007E\u00A0-\u00FF]/g, '?');
}

/** Width of Latin text in Helvetica, in points. */
export const widthOf = (s: string, size: number, bold = false) => {
  const w = bold ? HELV_BOLD : HELV;
  let total = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    total += c >= 32 && c <= 126 ? w[c - 32] : 556;
  }
  return (total * size) / 1000;
};

export const pdfString = (s: string) => `(${s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')})`;

// ------------------------------------------------------------------ Devanagari

/** The Indian scripts with a font, by Unicode block, and the Noto font each is drawn in. */
const SCRIPTS = [
  { font: 'NotoSansDevanagari', test: /[\u0900-\u097F\uA8E0-\uA8FF\u1CD0-\u1CFF]/ },
  { font: 'NotoSansBengali', test: /[\u0980-\u09FF]/ },
  { font: 'NotoSansGurmukhi', test: /[\u0A00-\u0A7F]/ },
  { font: 'NotoSansGujarati', test: /[\u0A80-\u0AFF]/ },
  { font: 'NotoSansOriya', test: /[\u0B00-\u0B7F]/ },
  { font: 'NotoSansTamil', test: /[\u0B80-\u0BFF]/ },
  { font: 'NotoSansTelugu', test: /[\u0C00-\u0C7F]/ },
  { font: 'NotoSansKannada', test: /[\u0C80-\u0CFF]/ },
  { font: 'NotoSansMalayalam', test: /[\u0D00-\u0D7F]/ },
];
/** Zero-width joiners and the danda, shared by several scripts, stay with the run they are in. */
const SHARED = new Set([0x200c, 0x200d, 0x0964, 0x0965]);
const scriptOf = (ch: string) => SCRIPTS.findIndex((x) => x.test.test(ch));

interface HbFont {
  nominalGlyph(unicode: number): number | undefined;
}
interface HbModule {
  Blob: new (data: ArrayBuffer | Uint8Array) => unknown;
  Face: new (blob: unknown, index?: number) => { upem: number; collectUnicodes(): Uint32Array | number[] };
  Font: new (face: unknown) => HbFont;
  Buffer: new () => {
    addText(s: string): void;
    guessSegmentProperties(): void;
    getGlyphInfos(): { codepoint: number; cluster: number }[];
    getGlyphPositions(): { xAdvance: number; xOffset: number; yOffset: number }[];
  };
  shape(font: HbFont, buffer: unknown): void;
}

interface Face {
  name: string;
  /** The font resource name on every page: /F3 and /F4 for Devanagari, /F5 and /F6 for Bengali, and so on. */
  ref: string;
  bold: boolean;
  file: Buffer;
  font: HbFont;
  upem: number;
  covers: Set<number>;
  /** Each glyph that stands for one character, back to that character. */
  chars: Map<number, string>;
  metrics: { bbox: number[]; ascent: number; descent: number };
}
let hb: HbModule | null = null;
/** Per script, in the order of SCRIPTS. */
let faces: { regular: Face; bold: Face }[] | null = null;
let loading: Promise<void> | null = null;

const FONT_DIR = path.resolve(__dirname, '../../assets/fonts');

/** The font's bounding box from 'head' and its ascent and descent from 'hhea', scaled to 1000 units. */
function metricsOf(ttf: Buffer, upem: number) {
  const tables = new Map<string, number>();
  const n = ttf.readUInt16BE(4);
  for (let i = 0; i < n; i++) tables.set(ttf.toString('latin1', 12 + i * 16, 16 + i * 16), ttf.readUInt32BE(20 + i * 16));
  const head = tables.get('head')!;
  const hhea = tables.get('hhea')!;
  const k = (v: number) => Math.round((v * 1000) / upem);
  return {
    bbox: [36, 38, 40, 42].map((o) => k(ttf.readInt16BE(head + o))),
    ascent: k(ttf.readInt16BE(hhea + 4)),
    descent: k(ttf.readInt16BE(hhea + 6)),
  };
}

/**
 * Loads HarfBuzz and the Indian-script fonts once (the app does so at start). If it has not run, or
 * failed, such text is shown as "?" as before.
 */
export function loadIndicFonts(): Promise<void> {
  loading ??= (async () => {
    // harfbuzzjs is an ES module that initialises itself with top-level await, so it is imported, not required.
    hb = (await import('harfbuzzjs')) as unknown as HbModule;
    const open = (name: string, ref: string, bold: boolean): Face => {
      const file = readFileSync(path.join(FONT_DIR, `${name}.ttf`));
      const face = new hb!.Face(new hb!.Blob(new Uint8Array(file)));
      const font = new hb!.Font(face);
      const covers = new Set(face.collectUnicodes());
      const chars = new Map<number, string>();
      for (const cp of [...covers].sort((a, b) => a - b)) {
        const gid = font.nominalGlyph(cp);
        if (gid !== undefined && !chars.has(gid)) chars.set(gid, String.fromCodePoint(cp));
      }
      return { name, ref, bold, file, font, upem: face.upem, covers, chars, metrics: metricsOf(file, face.upem) };
    };
    faces = SCRIPTS.map((x, i) => ({ regular: open(`${x.font}-Regular`, `F${3 + 2 * i}`, false), bold: open(`${x.font}-Bold`, `F${4 + 2 * i}`, true) }));
  })().catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

interface Glyph {
  gid: number;
  /** Advance and offsets in 1000ths of the font size. */
  adv: number;
  dx: number;
  dy: number;
  /** The text this glyph starts, for copying out of the PDF; empty for the rest of a cluster. */
  text: string;
  /** Index into the run's text where the glyph's cluster starts. */
  cluster: number;
}
type Run = { kind: 'latin'; text: string } | { kind: 'indic'; text: string; face: Face; glyphs: Glyph[] };

/**
 * One document's text: measures, fits and draws strings, and remembers which glyphs of which
 * Indian-script fonts it used so assemble() can embed those fonts with their widths and ToUnicode maps.
 */
export class PdfText {
  private used = new Map<Face, Map<number, string>>();
  private advances = new Map<Face, Map<number, number>>();
  private cache = new Map<string, Run[]>();

  /** Splits text into Latin runs (Helvetica) and runs of one Indian script (shaped), keeping spaces, digits and punctuation the font has with the script next to them. */
  runs(s: string, bold: boolean): Run[] {
    const key = `${bold ? 1 : 0}${s}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const text = s.normalize('NFC');
    const parts: { face: Face | null; text: string }[] = [];
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      const last = parts.at(-1);
      const script = faces ? scriptOf(ch) : -1;
      const own = script >= 0 ? (bold ? faces![script].bold : faces![script].regular) : null;
      // A character the running script's font has, and that belongs to no other script, stays in that run.
      const keep = !!last?.face && last.face.covers.has(cp) && (script < 0 || own === last.face || SHARED.has(cp));
      const face = keep ? last!.face : own;
      if (last && last.face === face) last.text += ch;
      else parts.push({ face, text: ch });
    }
    const out: Run[] = parts.map((p) => (p.face ? { kind: 'indic', text: p.text, face: p.face, glyphs: this.shape(p.text, p.face) } : { kind: 'latin', text: p.text }));
    this.cache.set(key, out);
    return out;
  }

  private shape(text: string, face: Face): Glyph[] {
    const buf = new hb!.Buffer();
    buf.addText(text);
    buf.guessSegmentProperties();
    hb!.shape(face.font, buf);
    const infos = buf.getGlyphInfos();
    const pos = buf.getGlyphPositions();
    const k = 1000 / face.upem;
    // Clusters are UTF-16 offsets into the text; each glyph that starts a cluster carries its text.
    const starts = [...new Set(infos.map((g) => g.cluster))].sort((a, b) => a - b);
    const seen = new Set<number>();
    return infos.map((g, i) => {
      const first = !seen.has(g.cluster);
      seen.add(g.cluster);
      const end = starts.find((c) => c > g.cluster) ?? text.length;
      return {
        gid: g.codepoint,
        adv: pos[i].xAdvance * k,
        dx: pos[i].xOffset * k,
        dy: pos[i].yOffset * k,
        text: first ? text.slice(g.cluster, end) : '',
        cluster: g.cluster,
      };
    });
  }

  width(s: string, size: number, bold = false): number {
    return this.runs(s, bold).reduce(
      (w, r) => w + (r.kind === 'latin' ? widthOf(winAnsi(r.text), size, bold) : (r.glyphs.reduce((a, g) => a + g.adv, 0) * size) / 1000),
      0,
    );
  }

  /** The text, cut short with "..." at a whole character (or cluster, in an Indian script) if it is wider than the space. */
  fit(s: string, width: number, size: number, bold = false): string {
    if (this.width(s, size, bold) <= width) return s;
    // Cut points: every code point in Latin runs, every cluster start in shaped runs.
    const cuts: number[] = [];
    let at = 0;
    const text = s.normalize('NFC');
    for (const r of this.runs(s, bold)) {
      if (r.kind === 'latin') {
        for (const ch of r.text) {
          cuts.push(at);
          at += ch.length;
        }
      } else {
        for (const c of [...new Set(r.glyphs.map((g) => g.cluster))].sort((a, b) => a - b)) cuts.push(at + c);
        at += r.text.length;
      }
    }
    for (let i = cuts.length - 1; i > 0; i--) {
      const out = `${text.slice(0, cuts[i]).trimEnd()}...`;
      if (this.width(out, size, bold) <= width) return out;
    }
    return '...';
  }

  /** PDF operators drawing the text with its baseline starting at x, y. */
  draw(s: string, x: number, y: number, size: number, bold = false): string {
    const ops: string[] = [];
    let cx = x;
    for (const r of this.runs(s, bold)) {
      if (r.kind === 'latin') {
        const t = winAnsi(r.text);
        ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${cx.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(t)} Tj ET`);
        cx += widthOf(t, size, bold);
        continue;
      }
      const face = r.face;
      let used = this.used.get(face);
      if (!used) this.used.set(face, (used = new Map()));
      const parts: string[] = [];
      let segment: string[] = [];
      let segX = cx;
      const flush = () => {
        if (segment.length) parts.push(`1 0 0 1 ${segX.toFixed(2)} ${y.toFixed(2)} Tm [${segment.join(' ')}] TJ`);
        segment = [];
      };
      for (const g of r.glyphs) {
        // For copying text out: a glyph of one character maps to it, a conjunct to its cluster.
        if (!used.get(g.gid)) used.set(g.gid, face.chars.get(g.gid) ?? g.text);
        const natural = this.glyphAdvance(face, g.gid);
        const hex = `<${g.gid.toString(16).padStart(4, '0')}>`;
        if (g.dx || g.dy) {
          flush();
          parts.push(`1 0 0 1 ${(cx + (g.dx * size) / 1000).toFixed(2)} ${(y + (g.dy * size) / 1000).toFixed(2)} Tm ${hex} Tj`);
          cx += (g.adv * size) / 1000;
          segX = cx;
          continue;
        }
        if (!segment.length) segX = cx;
        segment.push(hex);
        const fix = Math.round(natural - g.adv);
        if (fix) segment.push(String(fix));
        cx += (g.adv * size) / 1000;
      }
      flush();
      // ActualText gives viewers the text in logical order, whatever order the glyphs are drawn in.
      ops.push(`/Span << /ActualText <feff${utf16(r.text)}> >> BDC BT /${face.ref} ${size} Tf ${parts.join(' ')} ET EMC`);
    }
    return ops.join('\n');
  }

  /** The glyph's own advance (hmtx), which the PDF viewer applies; TJ adjusts it to the shaped advance. */
  private glyphAdvance(face: Face, gid: number): number {
    let known = this.advances.get(face);
    if (!known) this.advances.set(face, (known = new Map()));
    let w = known.get(gid);
    if (w === undefined) {
      w = hmtxAdvance(face, gid);
      known.set(gid, w);
    }
    return w;
  }

  /** PDF objects for the Indian-script fonts this document used, numbered from `first`, and the font resources naming them. */
  fontObjects(first: number): { objects: string[]; resources: string } {
    const objects: string[] = [];
    let resources = '';
    let id = first;
    for (const [face, used] of [...this.used].sort((a, b) => a[0].ref.localeCompare(b[0].ref, 'en', { numeric: true }))) {
      if (!used.size) continue;
      const [type0, cid, desc, file, cmap] = [id, id + 1, id + 2, id + 3, id + 4];
      id += 5;
      const gids = [...used.keys()].sort((a, b) => a - b);
      const widths = gids.map((g) => `${g} [${Math.round(this.glyphAdvance(face, g))}]`).join(' ');
      const name = face.name;
      const packed = deflateSync(face.file);
      objects.push(
        `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${cmap} 0 R >>`,
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /DW 0 /W [${widths}] /CIDToGIDMap /Identity >>`,
        `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${face.metrics.bbox.join(' ')}] /ItalicAngle 0 /Ascent ${face.metrics.ascent} /Descent ${face.metrics.descent} /CapHeight ${face.metrics.ascent} /StemV ${face.bold ? 120 : 80} /FontFile2 ${file} 0 R >>`,
        `<< /Length ${packed.length} /Length1 ${face.file.length} /Filter /FlateDecode >>\nstream\n${packed.toString('latin1')}\nendstream`,
        toUnicode(used),
      );
      resources += ` /${face.ref} ${type0} 0 R`;
    }
    return { objects, resources };
  }
}

/** A glyph's advance width from the font's hmtx table, in 1000ths of the font size. */
function hmtxAdvance(face: Face, gid: number): number {
  const t = face.file;
  const n = t.readUInt16BE(4);
  let hhea = 0;
  let hmtx = 0;
  for (let i = 0; i < n; i++) {
    const tag = t.toString('latin1', 12 + i * 16, 16 + i * 16);
    if (tag === 'hhea') hhea = t.readUInt32BE(20 + i * 16);
    if (tag === 'hmtx') hmtx = t.readUInt32BE(20 + i * 16);
  }
  const metrics = t.readUInt16BE(hhea + 34);
  const raw = t.readUInt16BE(hmtx + 4 * Math.min(gid, metrics - 1));
  return (raw * 1000) / face.upem;
}

const utf16 = (s: string) => [...Buffer.from(s, 'utf16le').swap16()].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The ToUnicode CMap: each glyph back to the text of the cluster it starts. */
function toUnicode(used: Map<number, string>): string {
  const pairs = [...used].filter(([, t]) => t).sort((a, b) => a[0] - b[0]);
  const blocks: string[] = [];
  for (let i = 0; i < pairs.length; i += 100) {
    const chunk = pairs.slice(i, i + 100);
    blocks.push(`${chunk.length} beginbfchar\n${chunk.map(([g, t]) => `<${g.toString(16).padStart(4, '0')}> <${utf16(t)}>`).join('\n')}\nendbfchar`);
  }
  const body =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
    `${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  return `<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`;
}
