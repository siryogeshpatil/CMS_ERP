import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the elective waitlist. In the reimbursements story the government sanctioned ₹18,000 of
// Rohan Deshmukh's ₹20,000 freeship. The accounts office bills Rohan the ₹2,000 it did not cover, and
// Rohan sees the new invoice on his phone.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());

test('the accounts office recovers the part of a freeship the government did not sanction', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Government reimbursements' }).click();
  await expect(page.getByRole('heading', { name: 'Government reimbursements' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('region', { name: 'Claims' }).getByRole('link', { name: /CLM\/\d{4}\/00001/ }).click();
  const rohan = page.getByRole('region', { name: 'Students in the claim' }).getByRole('row', { name: 'Rohan Deshmukh' });
  await rohan.getByRole('button', { name: 'Recover from student' }).click();
  const d = page.getByRole('dialog', { name: 'Recover ₹2,000 from Rohan Deshmukh' });
  await d.getByLabel('Note to the student').fill('Pay at the accounts office or online');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(rohan).toContainText(/Recovering ₹2,000 from the student on DAC\/INV\/\d{4}\/\d{5} · ₹2,000 due by/);
  await expect(rohan.getByRole('button', { name: 'Recover from student' })).toHaveCount(0);

  await rohan.getByRole('link', { name: /DAC\/INV/ }).click();
  await expect(page.getByText('Recovery: Government freeship sanctioned in part by the government')).toBeVisible();
});

test('Rohan sees the recovery invoice on his phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill('rohan.deshmukh@student.test');
  await page.getByLabel('Password').fill('Rohan-studies-2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/fees');
  await expect(page.getByText('Recovery: Government freeship sanctioned in part by the government').first()).toBeVisible();
  await page.goto('/portal/notifications');
  await expect(page.getByText('Fees due: Recovery: Government freeship sanctioned in part by the government')).toBeVisible();
});
