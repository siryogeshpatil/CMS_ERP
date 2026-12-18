import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the grievance stories. The admin sets up fees for the BCOM-2026 batch, with a
// lower tuition fee for the open category; Rohan (open category) pays part of it at the counter
// and sees his invoice and receipt on his phone. Approving the freeship needs a second person,
// which the API tests cover; here the admin sees that they cannot approve their own request.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'BCom first year 2026-27';

async function pick(select: Locator, text: string) {
  const option = select.locator('option', { hasText: text });
  await expect(option).toHaveCount(1);
  await select.selectOption((await option.getAttribute('value'))!);
}

test('the admin sets up fee heads, a freeship and a fee structure, and raises invoices', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Fee heads' }).click();
  for (const [code, name] of [['TUI', 'Tuition fee'], ['EXAM', 'Examination fee']]) {
    await page.getByRole('button', { name: 'New fee head' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Institution').selectOption({ label: COLLEGE });
    await d.getByLabel('Code').fill(code);
    await d.getByLabel('Name').fill(name);
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row', { name })).toBeVisible();
  }

  await nav(page).getByRole('link', { name: 'Scholarships and discounts' }).click();
  await page.getByRole('button', { name: 'New scheme' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Code').fill('FREESHIP');
  await d.getByLabel('Name *').fill('Government freeship');
  await d.getByLabel('Kind').selectOption('freeship');
  await d.getByLabel('Funded by').selectOption('government');
  await d.getByLabel('Worth').selectOption('full');
  await d.getByRole('checkbox', { name: 'Tuition fee' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: 'Government freeship' })).toContainText('Tuition fee waived in full');

  await nav(page).getByRole('link', { name: 'Fee structures' }).click();
  await page.getByRole('button', { name: 'New fee structure' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Code').fill('BCOM-Y1');
  await d.getByLabel('Name').fill(TITLE);
  await pick(d.getByLabel('Batch'), 'BCOM-2026');
  await d.getByLabel('Academic year').selectOption({ label: '2026-27' });
  await d.getByLabel('Due date').fill('2027-07-31');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();

  const lines: [string, string, string][] = [['Tuition fee', '', '25000'], ['Tuition fee', 'OPEN only', '20000'], ['Examination fee', '', '1500']];
  for (const [i, [head, cat, amount]] of lines.entries()) {
    await page.getByRole('button', { name: 'Add line' }).click();
    await page.getByLabel(`Line ${i + 1} fee head`).selectOption({ label: head });
    if (cat) await page.getByLabel(`Line ${i + 1} category`).selectOption({ label: cat });
    await page.getByLabel(`Line ${i + 1} amount`).fill(amount);
  }
  await expect(page.getByRole('region', { name: 'Fee lines' })).toContainText('₹26,500.00');
  await page.getByRole('button', { name: 'Save amounts' }).click();
  await expect(page.getByRole('status')).toContainText('Amounts saved.');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('status')).toContainText('Published.');
  await page.getByRole('button', { name: 'Raise invoices' }).click();
  await expect(page.getByRole('status')).toContainText(/Raised \d+ invoices?\./);
  await expect(page.getByLabel('Line 1 amount')).toBeDisabled();
});

test('the accounts office takes a part payment and asks for a freeship', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Invoices', exact: true }).click();
  await page.getByLabel('Search').fill('Rohan');
  const row = page.getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(row).toContainText('₹21,500.00');
  await row.getByRole('link').click();
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('Balance due₹21,500.00');

  await page.getByRole('button', { name: 'Record payment' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Amount (₹)').fill('5000');
  await d.getByLabel('Mode').selectOption('upi');
  await d.getByLabel('Reference').fill('UPI-771204');
  await d.getByRole('button', { name: 'Record and issue receipt' }).click();
  await expect(summary).toContainText('Balance due₹16,500.00');

  await page.getByRole('button', { name: 'Apply scholarship or discount' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Scheme').selectOption({ label: 'Government freeship (Freeship)' });
  await expect(d).toContainText('Worth on this invoice: ₹20,000.00');
  await d.getByLabel('Sanction or application number').fill('MAHADBT-2026-5512');
  await d.getByLabel('Reason').fill('Eligible for the state freeship');
  await d.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByRole('region', { name: 'Scholarships and discounts' })).toContainText('Waiting for approval');
  await expect(summary).toContainText('Balance due₹16,500.00');

  await page.getByRole('link', { name: 'Open the receipt' }).click();
  const receipt = page.getByRole('article', { name: 'Receipt' });
  await expect(receipt).toContainText('Rohan Deshmukh');
  await expect(receipt).toContainText('UPI · UPI-771204');
  await expect(receipt).toContainText('Amount received: ₹5,000.00');

  await nav(page).getByRole('link', { name: 'Fee approvals' }).click();
  await expect(page.getByRole('listitem', { name: 'Government freeship for Rohan Deshmukh' })).toContainText('someone else must decide it');
});

test('Rohan sees his fees and the receipt on his phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: /^Fees due: ₹16,500\.00 by 2027-07-31$/ })).toBeVisible();
  await page.getByRole('link', { name: 'Fees', exact: true }).click();
  const inv = page.getByRole('region', { name: TITLE });
  await expect(inv).toContainText('Tuition fee₹20,000.00');
  await expect(inv).toContainText('Balance₹16,500.00');
  await inv.getByRole('link', { name: /RCT/ }).click();
  await expect(page.getByRole('article', { name: 'Receipt' })).toContainText('Amount received: ₹5,000.00');
});

test('the fee report shows the dues and the collection', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Fee report' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByRole('region', { name: 'Collections' })).toContainText('UPI');
  await expect(page.getByRole('region', { name: 'Collections' })).toContainText('₹5,000.00');
  await expect(page.getByRole('table', { name: 'Dues by batch' })).toContainText('BCOM-2026');
});
