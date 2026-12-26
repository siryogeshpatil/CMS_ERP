import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the payroll filings stories. The office adds an income tax component and enters a
// year's tax rules (a simple flat rate, as test data), Faculty One chooses that regime and declares
// savings, and last month's payroll deducts the month's share of the year's tax.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
const LAST = last.toISOString().slice(0, 7);
const m = last.getUTCMonth() + 1;
const FY_YEAR = m >= 4 ? last.getUTCFullYear() : last.getUTCFullYear() - 1;
const FY = `${FY_YEAR}-04-01`;
const FY_LABEL = `${FY_YEAR}-${String((FY_YEAR + 1) % 100).padStart(2, '0')}`;
const LEFT = 12 - ((m + 12 - 4) % 12);

test('the office adds an income tax component and enters the year’s rules', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await expect(page.getByRole('heading', { name: 'Payroll', exact: true })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const comps = page.getByRole('region', { name: 'Salary components' });
  await comps.getByRole('button', { name: 'New component' }).click();
  const c = page.getByRole('dialog', { name: 'New salary component' });
  await c.getByLabel('Code').fill('TDS');
  await c.getByLabel('Name').fill('Income tax');
  await c.getByLabel('Earning or deduction').selectOption('deduction');
  await c.getByRole('button', { name: 'Save' }).click();
  await expect(comps.getByRole('row', { name: 'Income tax' })).toBeVisible();

  await page.getByRole('link', { name: 'Income tax rules' }).click();
  await expect(page.getByRole('heading', { name: 'Income tax rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Add rules' }).click();
  const d = page.getByRole('dialog', { name: 'New tax rules' });
  await d.getByLabel('Year starts on').fill(FY);
  await d.getByLabel('Regime').selectOption('old');
  await d.getByLabel('Applies to staff who do not choose').check();
  await d.getByLabel('Standard deduction (₹)').fill('0');
  await d.getByLabel('Slabs').fill('above 10');
  await d.getByLabel('Cess (%)').fill('0');
  await d.getByLabel('Deductions staff may claim').fill('80C | Savings | 150000');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('listitem', { name: `Old regime ${FY_LABEL}` })).toContainText('10% above');

  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await expect(page.getByRole('heading', { name: 'Payroll', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'PF, ESI, tax and bank details' }).click();
  // Wait for the page itself, or the institution may be picked on the page being left.
  await expect(page.getByRole('heading', { name: 'PF, ESI, tax and bank details' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'College details' });
  await form.getByLabel('Income tax is the deduction').selectOption({ label: 'Income tax' });
  await form.getByRole('button', { name: 'Save college details' }).click();
  await expect(page.getByRole('form', { name: 'College details' }).getByRole('status')).toContainText('Saved');
});

test('Faculty One declares savings in My HR', async ({ page }) => {
  await signIn(page, 'faculty.one@demo.test', 'Teach-Securely-2026!');
  await page.goto('/my-hr');
  const f = page.getByRole('form', { name: `Tax declaration ${FY_LABEL}` });
  await expect(f.getByLabel('Tax regime')).toHaveValue('old');
  await f.getByLabel('80C: Savings (₹)').fill('12000');
  await f.getByRole('button', { name: 'Save declaration' }).click();
  await expect(page.getByRole('region', { name: 'Income tax' }).getByRole('status')).toContainText('Saved');
});

test('last month’s payroll deducts the month’s share of the year’s tax', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await expect(page.getByRole('heading', { name: 'Payroll', exact: true })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('form', { name: 'Prepare payroll' }).getByLabel('Month').fill(LAST);
  await page.getByRole('button', { name: 'Prepare payroll' }).click();
  await expect(page.getByRole('heading', { name: `Payroll for ${LAST}` })).toBeVisible();
  const slip = page.getByRole('article', { name: 'Faculty One' });
  // ₹40,000 a month for the months left in the year, less the ₹12,000 declared, at 10%.
  const monthly = Math.round(((40000 * LEFT - 12000) * 10) / 100 / LEFT);
  const row = slip.getByRole('row', { name: /Income tax/ });
  await expect(row).toContainText(`₹${monthly.toLocaleString('en-IN')}`);
  await expect(row).toContainText('Old regime');
});
