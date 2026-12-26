import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the freeship recovery story. The month before last was paid on Faculty One's ₹40,000
// basic (the salary arrears story). The office now enters a revision down to ₹36,000 from that
// month's 2nd; recalculating last month's draft payroll recovers what was overpaid.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const month = (back: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 7);
const BEFORE_LAST = month(2);
const LAST = month(1);
const toPayroll = async (page: Page) => {
  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await expect(page.getByRole('heading', { name: 'Payroll', exact: true })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
};

test('a revision that lowers pay for a month already paid recovers the overpayment', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await toPayroll(page);
  const row = page.getByRole('region', { name: 'Salary structures' }).getByRole('row', { name: /Faculty One/ });
  await row.getByRole('button', { name: 'Revise' }).click();
  const d = page.getByRole('dialog', { name: 'Salary structure: Faculty One' });
  await expect(d).toContainText('recovers what was overpaid');
  await d.getByLabel('Applies from').fill(`${BEFORE_LAST}-02`);
  await d.getByLabel('Basic pay (₹ a month)').fill('36000');
  await d.getByLabel(/Provident fund/).check();
  await d.getByRole('button', { name: 'Save structure' }).click();
  await expect(d).toBeHidden();

  await page.getByRole('region', { name: 'Monthly payroll' }).getByRole('link', { name: LAST }).click();
  await expect(page.getByRole('heading', { name: `Payroll for ${LAST}` })).toBeVisible();
  await page.getByRole('button', { name: 'Recalculate' }).click();
  await expect(page.getByText('Worked out again from the structures and attendance.')).toBeVisible();
  const slip = page.getByRole('article', { name: 'Faculty One' });
  await expect(slip.getByRole('row', { name: /Basic pay/ })).toContainText('₹36,000');
  const recovery = slip.getByRole('row', { name: /Salary recovery/ });
  // Its 1st stays on ₹44,000 and the rest is on ₹36,000, against ₹40,000 paid.
  const days = new Date(Date.UTC(Number(BEFORE_LAST.slice(0, 4)), Number(BEFORE_LAST.slice(5, 7)), 0)).getUTCDate();
  const owed = 40000 - Math.round(44000 / days) - Math.round((36000 * (days - 1)) / days);
  await expect(recovery).toContainText(`−₹${owed.toLocaleString('en-IN')}`);
  await expect(recovery).toContainText('Pay revised down for');
});
