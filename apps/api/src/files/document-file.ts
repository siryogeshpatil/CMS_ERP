import { createHash } from 'node:crypto';
import { unprocessable } from '../common/problem';
import { cleanName, detect } from './detect';

/** Scans and photos of documents: PDF, PNG or JPEG, up to 5 MB. */
const MAX_BYTES = 5 * 1024 * 1024;
const KINDS = ['pdf', 'png', 'jpg'];

export interface DocumentFile {
  content: Buffer;
  kind: string;
  mediaType: string;
  name: string;
  size: number;
  sha: string;
}

/** Checks an uploaded document by its bytes, not its name. */
export function checkDocument(content: unknown, rawName: string | undefined): DocumentFile {
  if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
  if (content.length > MAX_BYTES) throw unprocessable('File too large', [{ path: 'file', message: 'a document can be at most 5 MB' }]);
  const found = detect(content);
  if (!found || !KINDS.includes(found.kind)) throw unprocessable('Unknown file type', [{ path: 'file', message: 'send a PDF, PNG or JPEG file' }]);
  return {
    content, kind: found.kind, mediaType: found.mediaType, name: cleanName(rawName, found.kind), size: content.length,
    sha: createHash('sha256').update(content).digest('hex'),
  };
}
