import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the transfers stories. Tanvi Joshi's HSC marksheet (code "marksheet") was accepted
// at admission, and she has a portal login from the electives stories.
test.describe.configure({ mode: 'serial' });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());

async function openTanvi(page: Page) {
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Tanvi');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Tanvi Joshi/ }).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Tanvi Joshi' })).toBeVisible();
}

test('the college lists the documents it keeps; the admission marksheet carries over', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Document types' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Add document type' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('marksheet');
  await d.getByLabel('Name').fill('HSC marksheet');
  await d.getByLabel('Required of every student').check();
  await d.getByLabel('Students may upload it on the portal').uncheck();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await page.getByRole('button', { name: 'Add document type' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('income');
  await d.getByLabel('Name').fill('Income certificate');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const types = page.getByRole('list', { name: 'Document types' });
  await expect(types.getByRole('listitem', { name: 'HSC marksheet' })).toContainText('Required · the office adds it');
  await expect(types.getByRole('listitem', { name: 'Income certificate' })).toContainText('Optional · students may upload');
  await expect(page.getByRole('region', { name: 'Students with documents to see to' })).toBeVisible();

  await openTanvi(page);
  const docs = page.getByRole('region', { name: 'Documents' });
  const mark = docs.getByRole('listitem', { name: 'HSC marksheet' });
  await expect(mark).toContainText('Verified');
  await expect(mark).toContainText('from the admission application');
  await expect(docs.getByRole('listitem', { name: 'Income certificate' })).toContainText('Not uploaded yet');
});

test('Tanvi uploads her income certificate on the portal', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(tanvi.email);
  await page.getByLabel('Password').fill(tanvi.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.getByRole('navigation', { name: 'Portal', exact: true }).getByRole('link', { name: 'Documents' }).click();
  const docs = page.getByRole('region', { name: 'Documents' });
  const mark = docs.getByRole('listitem', { name: 'HSC marksheet' });
  await expect(mark).toContainText('Verified');
  await expect(mark.getByRole('button', { name: /Upload|Replace/ })).toHaveCount(0);
  await docs.getByLabel('File for Income certificate').setInputFiles({ name: 'Income 2026.png', mimeType: 'image/png', buffer: PNG });
  const income = docs.getByRole('listitem', { name: 'Income certificate' });
  await expect(income).toContainText('Income 2026.png');
  await expect(income).toContainText('uploaded by you');
  await expect(income).toContainText('Waiting for verification');
});

test('the office verifies the income certificate', async ({ page }) => {
  await asAdmin(page);
  await openTanvi(page);
  const income = page.getByRole('region', { name: 'Documents' }).getByRole('listitem', { name: 'Income certificate' });
  await expect(income).toContainText('uploaded by the student');
  await income.getByRole('button', { name: 'Verify' }).click();
  await expect(income).toContainText('Verified');
  await expect(income.getByRole('button', { name: 'Verify' })).toHaveCount(0);
});
