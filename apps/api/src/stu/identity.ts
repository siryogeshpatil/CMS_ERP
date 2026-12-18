import { createHmac } from 'node:crypto';

// Verhoeff check digit, as used by UIDAI for Aadhaar numbers.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

/** The digit to append to `digits` so the whole number passes the Verhoeff check. */
export function verhoeffDigit(digits: string): number {
  let c = 0;
  [...digits].reverse().forEach((ch, i) => (c = D[c][P[(i + 1) % 8][Number(ch)]]));
  return INV[c];
}

export function verhoeffValid(num: string): boolean {
  let c = 0;
  [...num].reverse().forEach((ch, i) => (c = D[c][P[i % 8][Number(ch)]]));
  return c === 0;
}

/** Strips spaces and hyphens; null when the value is not a plausible Aadhaar number. */
export function normaliseAadhaar(input: string): string | null {
  const n = input.replace(/[\s-]/g, '');
  return /^[2-9][0-9]{11}$/.test(n) && verhoeffValid(n) ? n : null;
}

/** Keyed hash for finding the same person again without storing the number in clear. */
export function aadhaarHash(aadhaar: string, keyB64: string): string {
  return createHmac('sha256', Buffer.from(keyB64, 'base64')).update(`aadhaar:${aadhaar}`).digest('hex');
}

export const maskAadhaar = (last4: string | null) => (last4 ? `XXXX XXXX ${last4}` : null);
