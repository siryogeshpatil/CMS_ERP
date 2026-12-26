import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the announcement file stories. The college adds a domicile certificate that expires, Tanvi uploads hers on her
// phone, the office verifies it with a valid-until date, and Tanvi sees the date on the portal.
test.describe.configure({ mode: 'serial' });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const LABEL = 'Domicile certificate';
const nextYear = new Date().getFullYear() + 1;

test('the office verifies a document that expires with a valid-until date', async ({ page, browser }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Document types' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Add document type' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('domicile');
  await d.getByLabel('Name').fill(LABEL);
  await d.getByLabel(/^Expires/).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('list', { name: 'Document types' }).getByRole('listitem', { name: LABEL })).toContainText('students may upload · expires');

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(tanvi.email);
  await phone.getByLabel('Password').fill(tanvi.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto('/portal/documents');
  const mine = phone.getByRole('region', { name: 'Documents' });
  await mine.getByLabel(`File for ${LABEL}`).setInputFiles({ name: 'Domicile.png', mimeType: 'image/png', buffer: PNG });
  await expect(mine.getByRole('listitem', { name: LABEL })).toContainText('Waiting for verification');

  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Tanvi');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Tanvi Joshi/ }).getByRole('link').click();
  const doc = page.getByRole('region', { name: 'Documents' }).getByRole('listitem', { name: LABEL });
  await expect(doc.getByRole('button', { name: 'Verify' })).toBeDisabled();
  await doc.getByLabel(`${LABEL} valid until`).fill(`${nextYear}-03-31`);
  await doc.getByRole('button', { name: 'Verify' }).click();
  await expect(doc).toContainText('Verified');
  await expect(doc).toContainText(`Valid until 31 Mar ${nextYear}`);

  await phone.reload();
  const row = phone.getByRole('region', { name: 'Documents' }).getByRole('listitem', { name: LABEL });
  await expect(row).toContainText('Verified');
  await expect(row).toContainText(`Valid until 31 Mar ${nextYear}`);
  await expect(row.getByRole('button', { name: /Upload|Replace/ })).toHaveCount(0);
});
