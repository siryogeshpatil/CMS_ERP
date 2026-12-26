import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. The college took fees online since the online payment stories. Rohan, an alumnus,
// pledges a gift to the library fund on his phone and pays it online through the pretend gateway;
// the gift is received with an alumni receipt, and the office sees it was paid online.
test.describe.configure({ mode: 'serial' });

const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };

test('Rohan pledges a gift on his phone, pays it online and gets the receipt, and the office sees it paid online', async ({ page, browser }) => {
  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(rohan.email);
  await phone.getByLabel('Password').fill(rohan.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await phone.getByRole('link', { name: 'Alumni', exact: true }).click();
  const gifts = phone.getByRole('region', { name: 'Give back' });
  await gifts.getByLabel('Purpose').fill('Library fund');
  await gifts.getByLabel('Amount (₹)').fill('1500');
  await gifts.getByRole('button', { name: 'Pledge' }).click();
  await expect(phone.getByText('Thank you. Your pledge is recorded')).toBeVisible();
  const item = gifts.getByRole('listitem').filter({ hasText: 'Library fund' });
  await item.getByRole('button', { name: 'Pay online' }).click();

  await expect(phone.getByText('Pretend payment gateway')).toBeVisible();
  await expect(phone.getByText('Gift: Library fund.')).toBeVisible();
  await phone.getByRole('button', { name: 'Pay now' }).click();
  await expect(phone.getByRole('heading', { name: 'Your gift' })).toBeVisible();
  await expect(phone.getByRole('status')).toContainText('Thank you. ₹1,500.00 received for Library fund. Receipt');
  const dl = phone.waitForEvent('download');
  await phone.getByRole('link', { name: 'Download receipt' }).click();
  const file = readFileSync(await (await dl).path()).toString('latin1');
  expect(file.startsWith('%PDF')).toBe(true);
  expect(file).toContain('Library fund');
  await phone.getByRole('link', { name: 'Back to my alumni record' }).click();
  await expect(phone.getByRole('region', { name: 'Give back' }).getByRole('listitem').filter({ hasText: 'Library fund' })).toContainText('Received');
  await phone.close();

  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Contributions', exact: true }).click();
  const row = page.getByRole('row', { name: 'Rohan Deshmukh: Library fund' });
  await expect(row).toContainText('Paid online');
  await expect(row).toContainText('online · devpay_');
});

test('Rohan gives online on his phone without pledging first, and the office sees it was given online', async ({ page, browser }) => {
  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(rohan.email);
  await phone.getByLabel('Password').fill(rohan.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await phone.getByRole('link', { name: 'Alumni', exact: true }).click();
  const gifts = phone.getByRole('region', { name: 'Give back' });
  await gifts.getByLabel('Purpose').fill('Hostel renovation');
  await gifts.getByLabel('Amount (₹)').fill('2000');
  await gifts.getByRole('button', { name: 'Give online now' }).click();
  await expect(phone.getByText('Pretend payment gateway')).toBeVisible();
  await expect(phone.getByText('Gift: Hostel renovation.')).toBeVisible();
  await phone.getByRole('button', { name: 'Pay now' }).click();
  await expect(phone.getByRole('status')).toContainText('Thank you. ₹2,000.00 received for Hostel renovation. Receipt');
  await phone.getByRole('link', { name: 'Back to my alumni record' }).click();
  await expect(phone.getByRole('region', { name: 'Give back' }).getByRole('listitem').filter({ hasText: 'Hostel renovation' })).toContainText('Received');
  await phone.close();

  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Contributions', exact: true }).click();
  const row = page.getByRole('row', { name: 'Rohan Deshmukh: Hostel renovation' });
  await expect(row).toContainText('Given online in the alumni portal');
  await expect(row).toContainText('Paid online');
});
