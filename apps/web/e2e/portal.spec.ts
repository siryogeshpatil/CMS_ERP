import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, linkFromOutbox, signIn } from './fixtures';

// Runs after the exams stories: Rohan Deshmukh (BCOM-2026) attended the COM101 lecture yesterday
// and has a published semester 1 result (SGPA 7.5, COM101 B with grace). He has no email yet.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
const YESTERDAY = new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('the office gives a student portal access once their email is on record', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Rohan');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();

  const portal = page.getByRole('region', { name: 'Student portal' });
  await expect(portal).toContainText('No access');
  await expect(portal.getByRole('button', { name: 'Give portal access' })).toBeDisabled();

  await page.getByRole('button', { name: 'Edit details' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Email').fill(rohan.email);
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();

  await portal.getByRole('button', { name: 'Give portal access' }).click();
  await expect(portal.getByText(`A link to set a password was sent to ${rohan.email}.`)).toBeVisible();
  await expect(portal).toContainText('Invited, not signed in yet');
});

test('the student sets a password and sees only their own records on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(await linkFromOutbox(OUTBOX, rohan.email));
  await page.getByLabel('New password').fill(rohan.password);
  await page.getByLabel('Confirm password').fill(rohan.password);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByText('Your password is set.')).toBeVisible();

  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A student goes straight to the portal, never to the staff screens.
  await expect(page).toHaveURL(/\/portal$/);
  const details = page.getByRole('region', { name: 'My details' });
  await expect(details.getByRole('heading', { name: 'Rohan Deshmukh' })).toBeVisible();
  await expect(details).toContainText('BCOM 2026 · BCOM-2026');
  await expect(page.getByRole('region', { name: 'Attendance this term' })).toContainText('100%');

  const tabs = page.getByRole('navigation', { name: 'Portal sections' });
  await tabs.getByRole('link', { name: 'Timetable' }).click();
  await expect(page.getByRole('region', { name: weekdayOf(YESTERDAY) })).toContainText('20:00–21:00');
  await expect(page.getByRole('region', { name: weekdayOf(YESTERDAY) })).toContainText('COM101 · Financial Accounting');

  await tabs.getByRole('link', { name: 'Attendance' }).click();
  const term = page.getByRole('region', { name: 'Teaching term' });
  await expect(term).toContainText('COM101 · Financial Accounting');
  await expect(term).toContainText('1 present of 1');
  await expect(term).toContainText('Eligible');

  await tabs.getByRole('link', { name: 'Results' }).click();
  const sem1 = page.getByRole('region', { name: 'Period 1' });
  await expect(sem1).toContainText('Pass');
  await expect(sem1).toContainText('7.5');
  await expect(sem1).toContainText('+ 2 grace');
  await expect(sem1).toContainText('B (6)');

  await page.goto('/students');
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
});

test('the office sees the student has signed in, and can take access away with a reason', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Rohan');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();
  const portal = page.getByRole('region', { name: 'Student portal' });
  await expect(portal).toContainText('Active');
  await portal.getByRole('button', { name: 'Remove portal access' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Reason (saved in the audit log)').fill('Testing removal');
  await d.getByRole('button', { name: 'Remove portal access' }).click();
  await expect(portal).toContainText('Removed');
  await expect(portal.getByRole('button', { name: 'Give portal access' })).toBeEnabled();
});
