import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. The library charges Tanvi for a damaged copy of The Discovery of India, and she pays the
// charge online from the portal on her phone, through the pretend gateway, without visiting the counter.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

test('the desk charges Tanvi for a damaged book', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Circulation desk' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Find a borrower').fill('Tanvi');
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('listitem').filter({ hasText: 'Tanvi Joshi' }).getByRole('button', { name: 'Select' }).click();
  await page.getByLabel('Issue accession no.').fill('BK-0102');
  await page.getByRole('button', { name: 'Issue', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Issued The Discovery of India to Tanvi Joshi');
  await page.getByLabel('Return accession no.').fill('BK-0102');
  await page.getByLabel('Damage charge (₹)').fill('75');
  await page.getByLabel('Note').fill('Water damage');
  await page.getByRole('button', { name: 'Return', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Damage charged');
});

test('Tanvi pays the charge online on her phone and gets the library receipt', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(tanvi.email);
  await page.getByLabel('Password').fill(tanvi.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/library');
  await expect(page.getByText('Pay online below, or at the library counter.')).toBeVisible();
  const fines = page.getByRole('region', { name: 'Fines' });
  await expect(fines).toContainText('Damage: The Discovery of India');
  await fines.getByRole('button', { name: 'Pay ₹75.00 online' }).click();
  await expect(page).toHaveURL(/\/pay\/dev\//);
  await expect(page.getByRole('heading', { name: 'Pay ₹75.00' })).toBeVisible();
  await expect(page.getByText('Library fine: The Discovery of India.')).toBeVisible();
  await page.getByRole('button', { name: 'Pay now' }).click();
  await expect(page).toHaveURL(/\/portal\/library\/paid\?payment=/);
  await expect(page.getByText(/₹75\.00 received for the library fine: The Discovery of India\. Receipt/)).toBeVisible();
  await page.getByRole('link', { name: /\/LIB\// }).click();
  const receipt = page.getByRole('article', { name: 'Receipt' });
  await expect(receipt).toContainText('Amount ₹75.00');
  await expect(receipt).toContainText('Online, devpay_');
  await page.goto('/portal/library');
  await expect(page.getByRole('region', { name: 'Fines' }).getByRole('button', { name: /online/ })).toHaveCount(0);
});

test('the accounts office and the library see it paid', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Online payments' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('table', { name: 'Online payments' }).getByRole('row', { name: /Library fine/ });
  await expect(row).toContainText('Tanvi Joshi');
  await expect(row).toContainText('₹75.00');
  await expect(row).toContainText('Paid');
  await expect(row).toContainText('/LIB/');
  await nav(page).getByRole('link', { name: 'Library fines' }).click();
  await page.getByLabel('Show').selectOption('paid');
  const paid = page.getByRole('row', { name: 'Tanvi Joshi Damage 75' });
  await expect(paid).toContainText('Paid');
  await expect(paid).toContainText('/LIB/');
});
