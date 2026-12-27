import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the early-warning stories, so Asha Patil's fees are overdue. The office pulls the
// fees-outstanding report for the college, checks it on screen and downloads it as CSV, Excel (with its
// charts) and PDF; Faculty One is not offered fee reports.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const iso = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('the office previews fees outstanding and downloads it in three formats', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
  const list = page.getByRole('navigation', { name: 'Report list' });
  await list.getByRole('button', { name: 'Fees outstanding' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Due date from').fill(iso(-60));
  await page.getByLabel('Due date to').fill(iso(0));
  await page.getByRole('button', { name: 'Show preview' }).click();
  const table = page.getByRole('table', { name: 'Fees outstanding' });
  await expect(table.getByRole('row', { name: /Asha Patil/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText(`Institution: ${COLLEGE}`);
  // The charts sum every row; each can be read as a table.
  const chart = page.getByRole('figure', { name: 'Outstanding by batch' });
  await expect(chart.getByRole('listitem', { name: /^BCOM-2026: ₹/ })).toBeVisible();
  await chart.getByRole('button', { name: 'Show as table' }).click();
  await expect(chart.getByRole('table', { name: 'Outstanding by batch table' }).getByRole('row', { name: /BCOM-2026/ })).toBeVisible();
  await expect(page.getByRole('figure', { name: 'Outstanding by days overdue' })).toBeVisible();

  // A due-date window before her invoice leaves nothing.
  await page.getByLabel('Due date to').fill(iso(-30));
  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(page.getByText('No rows match these filters')).toBeVisible();
  await page.getByLabel('Due date to').fill(iso(0));

  let wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download CSV' }).click();
  let file = await wait;
  expect(file.suggestedFilename()).toMatch(/^fee-dues-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync(await file.path(), 'utf8');
  expect(csv.split('\r\n')[0]).toBe('\uFEFFInvoice,Enrolment no.,Student,Batch,Due date,Days overdue,Total,Paid,Balance');
  expect(csv).toContain('Asha Patil');

  wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Excel' }).click();
  file = await wait;
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/);
  const xlsx = readFileSync(await file.path());
  expect(xlsx.subarray(0, 2).toString()).toBe('PK');
  // Its two charts are on a Charts sheet, as Excel charts.
  expect(xlsx.includes('xl/worksheets/sheet2.xml')).toBe(true);
  expect(xlsx.includes('xl/charts/chart2.xml')).toBe(true);

  wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  file = await wait;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  expect(readFileSync(await file.path()).subarray(0, 5).toString()).toBe('%PDF-');
});

test('a faculty member is not offered fee reports', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await page.goto('/reports');
  await expect(page.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fees outstanding' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fee collection' })).toHaveCount(0);
});
