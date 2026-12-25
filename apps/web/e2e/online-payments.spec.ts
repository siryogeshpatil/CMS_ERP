import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Rohan Deshmukh still has portal access and owes fees on his BCom invoice. The
// test server uses the pretend gateway (PAYMENT_GATEWAY=dev) in place of the real gateway's page.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

test('the accounts office lets students pay fees online', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Online payments' }).click();
  await expect(page.getByRole('heading', { name: 'Online payments' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const setting = page.getByRole('region', { name: 'Online payments setting' });
  await expect(setting).toContainText('Students cannot pay online yet (gateway: pretend gateway for testing).');
  await setting.getByRole('button', { name: 'Let students pay online' }).click();
  await expect(page.getByText('Students can now pay fees online from the portal.')).toBeVisible();
  await expect(page.getByText('No online payments yet.')).toBeVisible();
});

test('Rohan pays part of his fees online on his phone and gets a receipt', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/fees');
  const form = page.getByRole('form', { name: /^Pay .+ online$/ }).first();
  await form.getByLabel('Amount to pay (₹)').fill('1000');
  await form.getByRole('button', { name: 'Pay online' }).click();
  await expect(page).toHaveURL(/\/pay\/dev\//);
  await expect(page.getByRole('heading', { name: 'Pay ₹1,000.00' })).toBeVisible();
  await page.getByRole('button', { name: 'Pay now' }).click();
  await expect(page).toHaveURL(/\/portal\/fees\/paid\?payment=/);
  await expect(page.getByText(/₹1,000\.00 received for .+\. Receipt/)).toBeVisible();
  await page.getByRole('link', { name: /\/RCT\// }).click();
  await expect(page.getByRole('article', { name: 'Receipt' })).toContainText('Amount received: ₹1,000.00');
});

test('the accounts office sees the online payment with its receipt', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Online payments' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('table', { name: 'Online payments' }).getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(row).toContainText('₹1,000.00');
  await expect(row).toContainText('Paid');
  await expect(row).toContainText('/RCT/');
});
