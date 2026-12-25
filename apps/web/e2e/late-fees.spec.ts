import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the fee stories, while Rohan is still a BCom student. The accounts office bills the BCOM-2026 batch an exam fee in two instalments, the
// first already ten days past, with a fine of ₹20 a day capped at ₹100. Rohan sees the plan and
// the fine on his phone; the office then moves his second instalment and waives his fine.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'BCom exam fee 2026-27';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function pick(select: Locator, text: string) {
  const option = select.locator('option', { hasText: text });
  await expect(option).toHaveCount(1);
  await select.selectOption((await option.getAttribute('value'))!);
}

async function openRohansInvoice(page: Page) {
  await nav(page).getByRole('link', { name: 'Fee structures' }).click();
  await page.getByRole('link', { name: TITLE }).click();
  await page.getByRole('link', { name: 'See invoices' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();
  await expect(page.getByRole('heading', { name: /Rohan Deshmukh/ })).toBeVisible();
}

test('the accounts office bills a fee in two instalments with a late fee', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Fee structures' }).click();
  await page.getByRole('button', { name: 'New fee structure' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Code').fill('BCOM-EXM');
  await d.getByLabel('Name').fill(TITLE);
  await pick(d.getByLabel('Batch'), 'BCOM-2026');
  await d.getByLabel('Academic year').selectOption({ label: '2026-27' });
  await d.getByLabel('Due date').fill(day(30));
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();

  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByLabel('Line 1 fee head').selectOption({ label: 'Examination fee' });
  await page.getByLabel('Line 1 amount').fill('1000');
  await page.getByRole('button', { name: 'Save amounts' }).click();
  await expect(page.getByRole('status')).toContainText('Amounts saved.');

  const plan = page.getByRole('region', { name: 'Instalments' });
  await expect(plan).toContainText('No instalments');
  for (const [i, [date, percent]] of [[day(-10), '50'], [day(30), '50']].entries()) {
    await plan.getByRole('button', { name: 'Add instalment' }).click();
    await plan.getByLabel(`Instalment ${i + 1} due date`).fill(date);
    await plan.getByLabel(`Instalment ${i + 1} percent`).fill(percent);
  }
  await expect(plan).toContainText('Adds up to 100%');
  await plan.getByRole('button', { name: 'Save instalments' }).click();
  await expect(page.getByRole('status')).toContainText('Instalments saved.');

  const late = page.getByRole('region', { name: 'Late fee' });
  await late.getByLabel('Late fee', { exact: true }).selectOption('per_day');
  await late.getByLabel('Late fee amount').fill('20');
  await late.getByLabel('Grace days').fill('0');
  await late.getByLabel('Late fee cap').fill('100');
  await late.getByRole('button', { name: 'Save late fee' }).click();
  await expect(page.getByRole('status')).toContainText('Late fee saved.');
  await expect(late).toContainText('₹20.00 a day after 0 grace days, at most ₹100.00.');

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('status')).toContainText('Published.');
  await page.getByRole('button', { name: 'Raise invoices' }).click();
  await expect(page.getByRole('status')).toContainText(/Raised \d+ invoices?\./);

  await page.getByRole('link', { name: 'See invoices' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();
  const section = page.getByRole('region', { name: 'Instalments and late fees' });
  await expect(section).toContainText('Overdue now: ₹500.00');
  await expect(section).toContainText('Instalment 1 · ₹100.00');
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText('Billed, with ₹100.00 late fees₹1,100.00');
});

test('Rohan sees his instalments and the late fee on his phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/fees');
  const inv = page.getByRole('region', { name: TITLE });
  await expect(inv).toContainText('Overdue');
  await expect(inv).toContainText(`1. ₹500.00 by ${day(-10)}`);
  await expect(inv).toContainText('Overdue: ₹500.00');
  await expect(inv).toContainText('Late fee for instalment 1');
  await expect(inv).toContainText('A late fee of ₹20.00 a day is added while an instalment is unpaid after its due date, up to ₹100.00.');
  await expect(inv).toContainText('Balance₹1,100.00');
});

test('the accounts office moves his second instalment and waives the fine', async ({ page }) => {
  await asAdmin(page);
  await openRohansInvoice(page);
  const section = page.getByRole('region', { name: 'Instalments and late fees' });
  await section.getByLabel('Instalment 2 new date').fill(day(45));
  await section.getByRole('button', { name: 'Move date' }).nth(1).click();
  await expect(section).toContainText(`Due by ${day(45)}`);

  await section.getByRole('button', { name: 'Waive' }).click();
  await section.getByLabel('Reason for waiving').fill('Exam form portal was down that week');
  await section.getByRole('button', { name: 'Waive late fee' }).click();
  await expect(section).toContainText('Waived');
  await expect(section).toContainText('waived by');
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText('Balance due₹1,000.00');
});
