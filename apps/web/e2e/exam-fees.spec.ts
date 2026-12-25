import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last, after the re-exam stories. The college charges ₹300 per paper for revaluation; Rohan
// asks for his COM102 end-semester paper (85 of 100) to be revalued, sees the fee on his Results and
// Fees pages, and the office cannot record revalued marks until it is paid.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

async function asRohan(page: Page, path: string) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto(path);
}

test('the examination office sets a revaluation fee', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Exam settings' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'Exam fees' });
  await expect(form.getByLabel('Fee head')).toBeEnabled();
  await expect(form.getByLabel('Fee head').locator('option')).not.toHaveCount(1);
  await form.getByLabel('Fee head').selectOption({ index: 1 });
  await form.getByLabel('Revaluation, per paper (₹)').fill('300');
  await form.getByRole('button', { name: 'Save fees' }).click();
  await expect(form.getByText('Saved. New requests and registrations are charged these fees.')).toBeVisible();
});

test('Rohan asks for a revaluation and sees the fee to pay', async ({ page }) => {
  await asRohan(page, '/portal/results');
  const paper = page.getByRole('region', { name: 'Revaluation' }).getByRole('listitem', { name: 'COM102 End-semester theory' });
  await paper.getByRole('button', { name: 'Ask for revaluation' }).click();
  await expect(paper).toContainText('The fee is ₹300, to pay within 7 days on the Fees page.');
  await paper.getByRole('button', { name: 'Send request' }).click();
  await expect(paper).toContainText('Asked, waiting');
  await expect(paper).toContainText('Fee ₹300 to pay by');
  await paper.getByRole('link', { name: 'Pay on the Fees page' }).click();
  await expect(page).toHaveURL(/\/portal\/fees/);
  await expect(page.getByRole('region', { name: 'Revaluation fee: COM102 End-semester theory' })).toContainText('300');
});

test('the office cannot record revalued marks until the fee is paid', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Revaluations' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const item = page.getByRole('listitem', { name: 'Rohan Deshmukh COM102' });
  await expect(item).toContainText(/Fee ₹300 not paid yet \(.+\/INV\/\d{4}\/\d{5}\)/);
  await item.getByRole('button', { name: 'Record revalued marks' }).click();
  await item.getByLabel('Revalued marks (out of 100)').fill('86');
  await item.getByRole('button', { name: 'Save revaluation' }).click();
  await expect(page.getByText(/The revaluation fee \(invoice .+\) is not paid yet/)).toBeVisible();
});
