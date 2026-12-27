import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after library-fines-online. Faculty One asks the college for a copy of the personal data it holds about them, from My HR.
// The office sees the request from staff, completes it, and Faculty One downloads the copy.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

test('Faculty One asks for a copy of their personal data from My HR', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await page.goto('/my-hr');
  await page.getByRole('link', { name: 'My privacy' }).first().click();
  await expect(page.getByRole('region', { name: 'Privacy contact' })).toContainText('Digital Personal Data Protection Act');
  await page.getByRole('button', { name: 'Make a request' }).click();
  const form = page.getByRole('form', { name: 'Make a request' });
  await form.getByLabel('What do you want?').selectOption({ label: 'Copy of my personal data' });
  await form.getByLabel('Details').fill('Please send me a copy of everything held about me in HR and payroll.');
  await form.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByRole('region', { name: 'My requests' }).getByRole('listitem', { name: 'Copy of my personal data' })).toContainText('Open');
});

test('the office completes it, and Faculty One downloads the copy', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Privacy requests', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Privacy requests' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('table', { name: 'Privacy requests' }).getByRole('row', { name: /Faculty One/ }).filter({ hasText: 'Copy of my personal data' });
  await expect(row).toContainText('Staff FAC-01');
  await row.getByRole('link', { name: 'Copy of my personal data' }).click();
  await expect(page.getByRole('link', { name: 'Open the staff record' })).toBeVisible();
  const form = page.getByRole('form', { name: 'Decide' });
  await form.getByLabel('Reply to the staff member').fill('Your copy is ready to download from My HR.');
  await form.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.getByText('Your copy is ready to download from My HR.')).toBeVisible();

  const mine = await browser.newPage();
  await signIn(mine, faculty.email, faculty.password);
  await mine.goto('/my-hr/privacy');
  const item = mine.getByRole('region', { name: 'My requests' }).getByRole('listitem', { name: 'Copy of my personal data' });
  await expect(item).toContainText('Your copy is ready to download from My HR.');
  const file = mine.waitForEvent('download');
  await item.getByRole('link', { name: 'Download my data' }).click();
  const copy = JSON.parse(readFileSync(await (await file).path(), 'utf8'));
  expect(copy.profile.employeeCode).toBe('FAC-01');
  expect(copy.privacyRequests[0]).toMatchObject({ kind: 'access', status: 'completed' });
});
