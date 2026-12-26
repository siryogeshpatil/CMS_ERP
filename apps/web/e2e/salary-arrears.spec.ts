import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the reminders story. The office pays the month before last on Faculty One's ₹40,000
// basic, then enters a revision to ₹44,000 from the start of that month; recalculating last
// month's draft payroll adds ₹4,000 of arrears for the month already paid.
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

test('a revision from a month already paid brings arrears into the next payroll', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await toPayroll(page);
  await page.getByRole('form', { name: 'Prepare payroll' }).getByLabel('Month').fill(BEFORE_LAST);
  await page.getByRole('button', { name: 'Prepare payroll' }).click();
  await expect(page.getByRole('heading', { name: `Payroll for ${BEFORE_LAST}` })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Faculty One' }).getByRole('row', { name: /Basic pay/ })).toContainText('₹40,000');
  await page.getByRole('button', { name: 'Finalise', exact: true }).click();
  await page.getByRole('button', { name: 'Finalise and issue payslips' }).click();
  await expect(page.getByText('Finalised. Staff can download their payslips.')).toBeVisible();

  await toPayroll(page);
  const row = page.getByRole('region', { name: 'Salary structures' }).getByRole('row', { name: /Faculty One/ });
  await row.getByRole('button', { name: 'Revise' }).click();
  const d = page.getByRole('dialog', { name: 'Salary structure: Faculty One' });
  await expect(d).toContainText('the next payroll pays the arrears');
  await d.getByLabel('Applies from').fill(`${BEFORE_LAST}-01`);
  await d.getByLabel('Basic pay (₹ a month)').fill('44000');
  await d.getByLabel(/Provident fund/).check();
  await d.getByRole('button', { name: 'Save structure' }).click();
  await expect(d).toBeHidden();

  await page.getByRole('region', { name: 'Monthly payroll' }).getByRole('link', { name: LAST }).click();
  await expect(page.getByRole('heading', { name: `Payroll for ${LAST}` })).toBeVisible();
  await page.getByRole('button', { name: 'Recalculate' }).click();
  await expect(page.getByText('Worked out again from the structures and attendance.')).toBeVisible();
  const slip = page.getByRole('article', { name: 'Faculty One' });
  await expect(slip.getByRole('row', { name: /Basic pay/ })).toContainText('₹44,000');
  const arrears = slip.getByRole('row', { name: /Arrears/ });
  await expect(arrears).toContainText('₹4,000');
  await expect(arrears).toContainText('Revised pay for');
});
