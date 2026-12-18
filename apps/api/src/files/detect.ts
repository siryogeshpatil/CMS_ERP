/**
 * Works out a file's kind from its own bytes. The name and the type the browser sends are not
 * trusted: a file is accepted only if its content matches a kind we know.
 */
export interface Detected {
  kind: string;
  mediaType: string;
}

export const FILE_KINDS = ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'png', 'jpg', 'txt', 'zip'] as const;
export type FileKind = (typeof FILE_KINDS)[number];

const MEDIA: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  png: 'image/png',
  jpg: 'image/jpeg',
  txt: 'text/plain; charset=utf-8',
  zip: 'application/zip',
};

const startsWith = (b: Buffer, sig: number[]) => sig.every((x, i) => b[i] === x);

/** Names of the entries in a zip's central directory (enough to tell Office files apart). */
function zipEntries(b: Buffer): string[] {
  const names: string[] = [];
  for (let i = 0; i + 46 <= b.length; ) {
    const at = b.indexOf('PK\x01\x02', i, 'latin1');
    if (at < 0 || at + 46 > b.length) break;
    const nameLen = b.readUInt16LE(at + 28);
    const extraLen = b.readUInt16LE(at + 30);
    const commentLen = b.readUInt16LE(at + 32);
    names.push(b.toString('utf8', at + 46, Math.min(b.length, at + 46 + nameLen)));
    i = at + 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function kindOf(b: Buffer): FileKind | null {
  if (b.length === 0) return null;
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpg';
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04])) {
    // ODF puts an uncompressed "mimetype" entry first.
    if (b.toString('latin1', 30, 38) === 'mimetype' && b.toString('latin1', 38, 77) === 'application/vnd.oasis.opendocument.text') return 'odt';
    const names = zipEntries(b);
    if (names.includes('[Content_Types].xml')) {
      if (names.some((n) => n.startsWith('word/'))) return 'docx';
      if (names.some((n) => n.startsWith('xl/'))) return 'xlsx';
      if (names.some((n) => n.startsWith('ppt/'))) return 'pptx';
    }
    return names.length ? 'zip' : null;
  }
  // Plain text: valid UTF-8 with no NUL bytes.
  if (b.includes(0)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b);
    return 'txt';
  } catch {
    return null;
  }
}

export function detect(b: Buffer): Detected | null {
  const kind = kindOf(b);
  return kind ? { kind, mediaType: MEDIA[kind] } : null;
}

/** A safe display name: no path, no control characters, at most 200 characters. */
export function cleanName(raw: string | undefined, kind: string): string {
  let name = '';
  try {
    name = decodeURIComponent(raw ?? '');
  } catch {
    name = raw ?? '';
  }
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200);
  return name || `file.${kind}`;
}
