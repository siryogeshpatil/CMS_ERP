import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the retention story. Faculty One and the staff member imported earlier are on the staff of the college.
// The office marks today, corrects Faculty One's mark with a reason, and Faculty One sees it.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('the office marks today and corrects a mark with a reason', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Staff attendance' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'Mark a day' });
  await expect(form.getByLabel('Day')).toHaveValue(today);
  await form.getByLabel('Mark for Faculty One').selectOption('on_duty');
  await form.getByLabel('Note for Faculty One').fill('University exam duty');
  await form.getByRole('button', { name: 'Mark everyone else present' }).click();
  await expect(form.getByLabel('Mark for Faculty One')).toHaveValue('on_duty');
  await form.getByRole('button', { name: 'Save the day' }).click();
  await expect(form).toContainText(/Saved \d+ marks?\./);
  const row = page.getByRole('table', { name: 'Register' }).getByRole('row', { name: /Faculty One/ });
  await expect(row.getByLabel(`${today}: On duty (University exam duty)`)).toHaveText('OD');

  await form.getByLabel('Mark for Faculty One').selectOption('present');
  await form.getByLabel('Note for Faculty One').fill('');
  await expect(form.getByLabel('Why are marks changing?')).toBeVisible();
  await form.getByLabel('Why are marks changing?').fill('The exam duty was moved to next week');
  await form.getByRole('button', { name: 'Save the day' }).click();
  await expect(form).toContainText('Saved 1 mark.');
  await expect(row.getByLabel(`${today}: Present`)).toHaveText('P');
});

test('Faculty One sees the mark in My HR', async ({ page }) => {
  await signIn(page, 'faculty.one@demo.test', 'Teach-Securely-2026!');
  await page.goto('/my-hr');
  await expect(page.getByRole('region', { name: 'My attendance' })).toContainText('1 present');
});
