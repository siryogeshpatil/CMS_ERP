import { createHmac } from 'node:crypto';
import { expect, type Page } from '@playwright/test';

// Test-only accounts for the throwaway e2e database.
export const E2E = {
  admin: { email: 'admin@demo.test', password: 'E2E-admin-pass-2026' },
};

function base32Decode(s: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP, the same algorithm an authenticator app uses. */
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString();
  return n.padStart(6, '0');
}

export async function signIn(page: Page, email: string, password: string, mfaSecret?: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (mfaSecret) {
    await page.getByLabel('Verification code').fill(totp(mfaSecret));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

/** Finds the newest link in the development mail folder for this address. */
export async function linkFromOutbox(dir: string, to: string): Promise<string> {
  const { readdir, readFile } = await import('node:fs/promises');
  const path = await import('node:path');
  for (let i = 0; i < 20; i++) {
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(`-${to}.txt`)).sort();
    if (files.length) {
      const text = await readFile(path.join(dir, files[files.length - 1]), 'utf8');
      const m = text.match(/https?:\/\/\S+/);
      if (m) return m[0];
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No message for ${to} in ${dir}`);
}
