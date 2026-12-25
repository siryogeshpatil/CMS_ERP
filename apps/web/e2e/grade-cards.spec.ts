import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the saved reports stories. BCOM-2026's period 1 result is published (revised after
// Rohan Deshmukh's revaluation). The office prints grade cards; Rohan downloads his own.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const BATCH = 'BCOM-2026 · BCom first year 2026';
const isPdf = (b: Buffer) => b.subarray(0, 5).toString() === '%PDF-';
const pageCount = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

test('the office prints the batch grade cards and one student’s', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Results', exact: true }).click();
  await expect(async () => {
    await page.getByLabel('Batch').selectOption({ label: BATCH }, { timeout: 2000 });
    await page.getByLabel('Academic year').selectOption({ label: '2026-27' }, { timeout: 2000 });
    await expect(page).toHaveURL(/\/results\?batchId=.+&academicYearId=.+/, { timeout: 2000 });
  }).toPass();
  await page.getByRole('link', { name: 'Period 1', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Revise' })).toBeVisible();

  let wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Grade cards (PDF)' }).click();
  let file = await wait;
  expect(file.suggestedFilename()).toBe('grade-card-BCOM-2026-period-1.pdf');
  const all = readFileSync(await file.path());
  expect(isPdf(all)).toBe(true);
  expect(pageCount(all)).toBeGreaterThanOrEqual(2);
  expect(all.toString('latin1')).toMatch(/\(Grade card \\\(revised, revision \d+\\\)\) Tj/);

  wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Grade card for Rohan Deshmukh' }).click();
  file = await wait;
  const one = readFileSync(await file.path());
  expect(pageCount(one)).toBe(1);
  expect(one.toString('latin1')).toContain('(Rohan Deshmukh) Tj');
});

test('Rohan downloads his grade card on the portal', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/results');
  const wait = page.waitForEvent('download');
  await page.getByRole('region', { name: 'Period 1' }).getByRole('link', { name: 'Grade card (PDF)' }).click();
  const file = await wait;
  const b = readFileSync(await file.path());
  expect(isPdf(b)).toBe(true);
  expect(b.toString('latin1')).toContain('(Rohan Deshmukh) Tj');
});
