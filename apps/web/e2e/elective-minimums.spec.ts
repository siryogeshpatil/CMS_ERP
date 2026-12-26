import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the salary recovery story. In BCOM-2026's semester 3 window, the office registers Asha
// for COM302 again and sets COM302 to run only for at least three students. With one, the office
// withdraws it; Asha is told, and Tanvi sees on her phone that it will not run.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const REASON = 'Too few students chose it this term';

test('the office withdraws an elective too few students chose', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Electives', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Electives' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: /Open BCOM-2026 Semester 3/ }).click();

  const students = page.getByRole('region', { name: 'Students' });
  await students.getByRole('button', { name: 'Register a student' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Student').selectOption({ label: 'Asha Patil (DAC-00001)' });
  await d.getByLabel('Subject').selectOption({ label: 'COM302 · Advanced Accounting' });
  await d.getByLabel('Waive prerequisites: reason').fill('Passed COM101 at her previous college');
  await d.getByRole('button', { name: 'Register' }).click();
  await expect(d).toBeHidden();

  const subjects = page.getByRole('region', { name: 'Subjects' });
  await subjects.getByLabel('Minimum: COM302').fill('3');
  await subjects.getByRole('button', { name: 'Save seats and minimums' }).click();
  await expect(page.getByText('Seats saved.')).toBeVisible();
  const com302 = subjects.getByRole('row', { name: /COM302/ });
  await expect(com302).toContainText('2 short');

  await com302.getByRole('button', { name: 'Withdraw COM302' }).click();
  const confirm = page.getByRole('dialog', { name: 'Withdraw COM302 Advanced Accounting' });
  await expect(confirm).toContainText('1 of the 3 students needed chose it.');
  await confirm.getByLabel('Reason (saved in the audit log)').fill(REASON);
  await confirm.getByRole('button', { name: 'Withdraw COM302' }).click();
  await expect(confirm).toBeHidden();
  await expect(com302).toContainText('Withdrawn');
  await expect(com302).toContainText(REASON);
  await expect(students.getByRole('row', { name: 'Asha Patil' })).toContainText('To choose');
});

test('Tanvi sees on her phone that COM302 will not run', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill('tanvi.joshi@student.test');
  await page.getByLabel('Password').fill('Tanvi-studies-2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Electives' }).click();
  const com302 = page.getByRole('region', { name: 'Semester 3 electives' }).getByRole('listitem', { name: 'COM302 Advanced Accounting' });
  await expect(com302).toContainText('Not running');
  await expect(com302).toContainText(`This subject will not run: ${REASON}.`);
  await expect(com302.getByRole('button')).toHaveCount(0);
});
