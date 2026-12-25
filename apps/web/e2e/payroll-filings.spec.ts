import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the WhatsApp stories. This month's payroll was finalised in the payroll story with
// Faculty One on ₹40,000 basic and PF. The office enters its PF details and Faculty One's UAN and
// bank account, then downloads the PF return and the bank salary file.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';
const MONTH = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);

test('the office enters its PF details and Faculty One’s UAN and bank account', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await page.getByRole('link', { name: 'PF, ESI, tax and bank details' }).click();
  await expect(page.getByRole('heading', { name: 'PF, ESI, tax and bank details' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'College details' });
  await form.getByLabel('PF establishment code').fill('MHPUN0012345000');
  await form.getByLabel("Employee's PF is the deduction").selectOption({ label: 'Provident fund' });
  await form.getByRole('group', { name: 'PF wages are made up of' }).getByLabel('Basic pay').check();
  await form.getByLabel("Employer's share (% of PF wages)").fill('12');
  await form.getByLabel('Of which pension (EPS) (%)').fill('8.33');
  await form.getByLabel('Wage ceiling for pension (₹)').fill('15000');
  await form.getByLabel('TAN').fill('PNEA1234');
  await form.getByRole('button', { name: 'Save college details' }).click();
  await expect(form.getByRole('alert')).toContainText('TAN');
  await form.getByLabel('TAN').fill('');
  await form.getByRole('button', { name: 'Save college details' }).click();
  await expect(page.getByRole('form', { name: 'College details' }).getByRole('status')).toContainText('Saved');

  const row = page.getByRole('table', { name: 'Staff accounts' }).getByRole('row', { name: /Faculty One/ });
  await row.getByRole('button', { name: 'Edit details for Faculty One' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('UAN').fill('100900800700');
  await d.getByLabel('Account holder').fill('Faculty One');
  await d.getByLabel('Account number').fill('009988776655');
  await d.getByLabel('IFSC').fill('SBIN0004321');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(row).toContainText('100900800700');
  await expect(row).toContainText('ending 6655');
  await expect(row).not.toContainText('009988776655');
});

test('the office downloads the PF return and the bank file for the finalised month', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Payroll' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('region', { name: 'Monthly payroll' }).getByRole('link', { name: MONTH }).click();
  const files = page.getByRole('region', { name: 'Statutory and bank files' });
  const pf = files.getByRole('listitem', { name: 'PF return (ECR)' });
  await expect(pf).toContainText('1 person');
  // ESI is not set up, so the office sees what it needs.
  await expect(files.getByRole('listitem', { name: 'ESI contributions' })).toContainText('Enter the ESI employer code');
  const ecr = await page.request.get((await pf.getByRole('link', { name: 'Download TXT' }).getAttribute('href'))!);
  expect(ecr.status()).toBe(200);
  const line = (await ecr.text()).trim().split('\n').find((l) => l.startsWith('100900800700'));
  // Basic ₹40,000 with PF capped at ₹1,800; pension on the ₹15,000 ceiling is ₹1,250, and the rest of the employer's ₹4,800 is ₹3,550.
  expect(line?.split('#~#').slice(1)).toEqual(['Faculty One', '40000', '40000', '15000', '15000', '1800', '1250', '3550', '0', '0']);

  const bank = files.getByRole('listitem', { name: 'Bank salary transfers' });
  const res = await page.request.get((await bank.getByRole('link', { name: 'Download CSV' }).getAttribute('href'))!);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain(`Faculty One,009988776655,SBIN0004321,38200.00,Salary ${MONTH}`);
});
