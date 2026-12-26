import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the freeship recovery story. The month before last was paid on Faculty One's ₹40,000
// basic (the salary arrears story). The office now enters a revision down to ₹36,000 from that
// month; recalculating last month's draft payroll recovers the ₹4,000 overpaid.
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
  await d.getByRole('button', { name: 'Save structure' }).click();
  await expect(d).toBeHidden();

  await page.getByRole('region', { name: 'Monthly payroll' }).getByRole('link', { name: LAST }).click();
  await expect(page.getByRole('heading', { name: `Payroll for ${LAST}` })).toBeVisible();
  await page.getByRole('button', { name: 'Recalculate' }).click();
  await expect(page.getByText('Worked out again from the structures and attendance.')).toBeVisible();
  const slip = page.getByRole('article', { name: 'Faculty One' });
  await expect(slip.getByRole('row', { name: /Basic pay/ })).toContainText('₹36,000');
  const recovery = slip.getByRole('row', { name: /Salary recovery/ });
  await expect(recovery).toContainText('−₹4,000');
  await expect(recovery).toContainText('Pay revised down for');
});
