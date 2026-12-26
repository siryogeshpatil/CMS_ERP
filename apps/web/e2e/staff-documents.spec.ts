import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the leave year-end story. The office adds medical leave that needs a document for more
// than one day; Faculty One attaches the paper's first page to the verified paper (which then needs
// verifying again), applies for two days of medical leave and attaches a certificate; the office sees it.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const iso = (d: Date) => d.toISOString().slice(0, 10);
// A Thursday at least five weeks away (clear of the leave in the HR and workflow stories), and the Friday after it.
const from = (() => {
  let d = new Date(Date.now() + 35 * 86400000);
  while (d.getUTCDay() !== 4) d = new Date(d.getTime() + 86400000);
  return iso(d);
})();
const to = iso(new Date(Date.parse(`${from}T00:00:00Z`) + 86400000));

test('the office asks for a document on medical leave over a day', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Leave types and rules' }).click();
  await expect(page.getByRole('heading', { name: 'Leave types and rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New leave type' }).click();
  const d = page.getByRole('dialog', { name: 'New leave type' });
  await d.getByLabel('Code').fill('ML');
  await d.getByLabel('Name').fill('Medical leave');
  await d.getByLabel('Days a year').fill('10');
  await d.getByLabel('Document needed for more than (days)').fill('1');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('row', { name: 'Medical leave' })).toContainText('a document for more than 1 day');
});

test('a teacher attaches a paper’s first page and a medical certificate', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  const research = page.getByRole('region', { name: 'Research and publications' });
  const paper = research.getByRole('listitem', { name: 'Digital payments in rural Maharashtra' });
  await expect(paper).toContainText('Verified');
  await paper.getByLabel('Attach certificate for Digital payments in rural Maharashtra').setInputFiles({ name: 'first-page.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(page.getByText('File attached. HR will verify the entry again.')).toBeVisible();
  await expect(paper.getByRole('link', { name: 'first-page.pdf' })).toBeVisible();
  await expect(paper).toContainText('Not verified');

  await page.getByRole('button', { name: 'Apply for leave' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Leave type').selectOption({ label: 'Medical leave (10 left)' });
  await d.getByLabel('From').fill(from);
  await d.getByLabel('To').fill(to);
  await d.getByLabel('Reason').fill('Viral fever');
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Applied for 2 days of Medical leave.')).toBeVisible();
  const leave = page.getByRole('listitem', { name: `Medical leave ${from}` });
  await expect(leave).toContainText('This leave needs a supporting document');
  await leave.getByLabel(`Attach document for Medical leave ${from}`).setInputFiles({ name: 'Medical certificate.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(page.getByText('Document attached.')).toBeVisible();
  await expect(leave.getByRole('link', { name: 'Medical certificate.pdf' })).toBeVisible();
  await expect(leave).not.toContainText('This leave needs a supporting document');
});

test('the office sees the certificate with the request', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Leave requests' }).click();
  const row = page.getByRole('row', { name: /Faculty One Medical leave/ });
  const link = row.getByRole('link', { name: 'Medical certificate.pdf' });
  await expect(link).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toBe('Medical certificate.pdf');
});
