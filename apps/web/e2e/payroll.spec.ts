import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Faculty One has a staff profile and was marked present today. The office sets up basic
// pay and provident fund, gives Faculty One a structure, prepares this month and finalises it, and
// Faculty One finds the payslip in My HR.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';
const MONTH = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);

test('the office sets up pay, prepares this month and finalises it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const comps = page.getByRole('region', { name: 'Salary components' });
  await comps.getByRole('button', { name: 'New component' }).click();
  let d = page.getByRole('dialog', { name: 'New salary component' });
  await d.getByLabel('Code').fill('BASIC');
  await d.getByLabel('Name').fill('Basic pay');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(comps.getByRole('row', { name: 'Basic pay' })).toContainText('Fixed amount, reduced for loss of pay');
  await comps.getByRole('button', { name: 'New component' }).click();
  d = page.getByRole('dialog', { name: 'New salary component' });
  await d.getByLabel('Code').fill('PF');
  await d.getByLabel('Name').fill('Provident fund');
  await d.getByLabel('Earning or deduction').selectOption('deduction');
  await d.getByLabel('Worked out as').selectOption('percent');
  await d.getByLabel('Percentage').fill('12');
  await d.getByLabel('Of earnings').fill('BASIC');
  await d.getByLabel('At most').fill('1800');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(comps.getByRole('row', { name: 'Provident fund' })).toContainText('12% of BASIC, at most ₹1,800');

  const row = page.getByRole('region', { name: 'Salary structures' }).getByRole('row', { name: /Faculty One/ });
  await row.getByRole('button', { name: 'Set structure' }).click();
  d = page.getByRole('dialog', { name: 'Salary structure: Faculty One' });
  await d.getByLabel('Applies from').fill('2024-04-01');
  await d.getByLabel('Basic pay (₹ a month)').fill('40000');
  await d.getByLabel(/Provident fund/).check();
  await d.getByRole('button', { name: 'Save structure' }).click();
  await expect(row).toContainText('From 2024-04-01: fixed earnings ₹40,000 a month');

  await page.getByRole('form', { name: 'Prepare payroll' }).getByLabel('Month').fill(MONTH);
  await page.getByRole('button', { name: 'Prepare payroll' }).click();
  await expect(page.getByRole('heading', { name: `Payroll for ${MONTH}` })).toBeVisible();
  const slip = page.getByRole('article', { name: 'Faculty One' });
  await expect(slip.getByRole('row', { name: /Basic pay/ })).toContainText('₹40,000');
  await expect(slip.getByRole('row', { name: /Provident fund/ })).toContainText('₹1,800');
  await expect(slip).toContainText('₹38,200');
  await page.getByRole('button', { name: 'Finalise', exact: true }).click();
  await page.getByRole('button', { name: 'Finalise and issue payslips' }).click();
  await expect(page.getByText('Finalised. Staff can download their payslips.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recalculate' })).toHaveCount(0);
});

test('Faculty One downloads the payslip from My HR', async ({ page }) => {
  await signIn(page, 'faculty.one@demo.test', 'Teach-Securely-2026!');
  await page.goto('/my-hr');
  const item = page.getByRole('region', { name: 'My payslips' }).getByRole('listitem', { name: `Payslip ${MONTH}` });
  await expect(item).toContainText('net ₹38,200');
  const href = await item.getByRole('link', { name: 'Download' }).getAttribute('href');
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/pdf');
});
