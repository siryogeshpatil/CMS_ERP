import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the scheduled announcements story. From the electives stories, Tanvi has COM301 and
// Asha COM302 (a prerequisite waived). The office moves Asha to COM301 in Tanvi's place and limits it
// to that one seat; Tanvi joins the waitlist on her phone, and when the office drops COM301 for Asha,
// Tanvi gets the seat at once and is told.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
async function openWindow(page: Page) {
  await nav(page).getByRole('link', { name: 'Electives', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Electives' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: /Open BCOM-2026 Semester 3/ }).click();
}
async function tanviElectives(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(tanvi.email);
  await page.getByLabel('Password').fill(tanvi.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Electives' }).click();
  return page.getByRole('region', { name: 'Semester 3 electives' }).getByRole('listitem', { name: 'COM301 Marketing Management' });
}

test('the office gives Asha the only COM301 seat', async ({ page }) => {
  await asAdmin(page);
  await openWindow(page);
  const students = page.getByRole('region', { name: 'Students' });
  await students.getByRole('row', { name: 'Tanvi Joshi' }).getByRole('button', { name: 'Drop COM301' }).click();
  await expect(page.getByText('COM301 dropped for Tanvi Joshi.')).toBeVisible();
  await students.getByRole('row', { name: 'Asha Patil' }).getByRole('button', { name: 'Drop COM302' }).click();
  await expect(page.getByText('COM302 dropped for Asha Patil.')).toBeVisible();
  await students.getByRole('button', { name: 'Register a student' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Student').selectOption({ label: 'Asha Patil (DAC-00001)' });
  await d.getByLabel('Subject').selectOption({ label: 'COM301 · Marketing Management' });
  await d.getByRole('button', { name: 'Register' }).click();
  await expect(d).toBeHidden();
  const subjects = page.getByRole('region', { name: 'Subjects' });
  await subjects.getByLabel('Seats: COM301').fill('1');
  await subjects.getByRole('button', { name: 'Save seats' }).click();
  await expect(page.getByText('Seats saved.')).toBeVisible();
});

test('Tanvi joins the COM301 waitlist on her phone', async ({ page }) => {
  const com301 = await tanviElectives(page);
  await expect(com301).toContainText('0 seats left');
  await com301.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(com301).toContainText('Waiting');
  await expect(com301).toContainText('you are number 1 on the waitlist');
});

test('a seat freed by the office goes to Tanvi, who is told', async ({ page }) => {
  await asAdmin(page);
  await openWindow(page);
  await expect(page.getByRole('region', { name: 'Subjects' }).getByRole('row', { name: /COM301/ })).toContainText('1 waiting');
  const students = page.getByRole('region', { name: 'Students' });
  await students.getByRole('row', { name: 'Asha Patil' }).getByRole('button', { name: 'Drop COM301' }).click();
  await expect(page.getByText('COM301 dropped for Asha Patil.')).toBeVisible();
  await expect(students.getByRole('row', { name: 'Tanvi Joshi' })).toContainText('from the waitlist');

  await page.context().clearCookies();
  const com301 = await tanviElectives(page);
  await expect(com301).toContainText('Registered');
  await page.goto('/portal/notifications');
  await expect(page.getByText('You have a seat in COM301 Marketing Management')).toBeVisible();
});
