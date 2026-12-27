import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after catalogue-import. Tanvi asks for a password reset link on her phone; the office then finds it in the
// message log, sent to her masked address, and cannot send it again from there.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('a password reset link shows in the message log', async ({ page, browser }) => {
  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByRole('button', { name: 'Forgot password?' }).click();
  await phone.getByLabel('Email').fill('tanvi.joshi@student.test');
  await phone.getByRole('button', { name: 'Send reset link' }).click();
  await expect(phone.getByText('a reset link is on its way')).toBeVisible();

  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Message log' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  const row = page.getByRole('table', { name: 'Deliveries' }).getByRole('row').filter({ hasText: 'Password reset link' }).first();
  await expect(row).toContainText('t***@student.test');
  await expect(row).toContainText('Sent');
  await expect(row.getByRole('button', { name: 'Send again' })).toHaveCount(0);
});
