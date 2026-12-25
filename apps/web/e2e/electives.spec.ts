import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, linkFromOutbox, signIn } from './fixtures';

// Semester 3 of BCOM 2026 has electives COM301 and COM302 (group Discipline), from the academics stories.
// Tanvi Joshi was enrolled in BCOM-2026 by the admission documents stories and has passed nothing yet.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
async function openElectives(page: Page) {
  await nav(page).getByRole('link', { name: 'Electives', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Electives' })).toBeVisible();
  // The admin sees both colleges, so the page asks which one once its list has loaded.
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('the admin makes COM101 a prerequisite and opens elective registration for semester 3', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Subjects', exact: true }).click();
  await page.getByRole('row', { name: /COM302/ }).getByRole('link', { name: 'Syllabus' }).click();
  const pre = page.getByRole('region', { name: 'Prerequisites' });
  await expect(pre).toContainText('None.');
  await pre.getByLabel('Add a prerequisite').selectOption({ label: 'COM101 · Financial Accounting' });
  await pre.getByRole('button', { name: 'Add' }).click();
  await expect(pre).toContainText('COM101 · Financial Accounting');

  await openElectives(page);
  await page.getByRole('button', { name: 'New window' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Batch').selectOption({ label: 'BCOM-2026 · BCom first year 2026' });
  await d.getByLabel('Period number').fill('3');
  await d.getByLabel('Opens').fill(day(-1));
  await d.getByLabel('Closes').fill(day(7));
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(d).toBeHidden();
  const subjects = page.getByRole('region', { name: 'Subjects' });
  await expect(subjects).toContainText('COM301 · Marketing Management');
  await expect(subjects.getByRole('row', { name: /COM302/ })).toContainText('COM101');
  await subjects.getByLabel('Seats: COM301').fill('40');
  await subjects.getByRole('button', { name: 'Save seats' }).click();
  await expect(page.getByText('Seats saved.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Students' }).getByRole('row', { name: 'Tanvi Joshi' })).toContainText('To choose');

  // Tanvi gets a portal login.
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Tanvi');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Tanvi Joshi/ }).getByRole('link').click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  const e = page.getByRole('dialog');
  await e.getByLabel('Email').fill(tanvi.email);
  await e.getByRole('button', { name: 'Save' }).click();
  await expect(e).toBeHidden();
  await page.getByRole('region', { name: 'Student portal' }).getByRole('button', { name: 'Give portal access' }).click();
  await expect(page.getByText(`A link to set a password was sent to ${tanvi.email}.`)).toBeVisible();
});

test('Tanvi chooses her elective on her phone; COM302 needs COM101 first', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(await linkFromOutbox(OUTBOX, tanvi.email));
  await page.getByLabel('New password').fill(tanvi.password);
  await page.getByLabel('Confirm password').fill(tanvi.password);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByText('Your password is set.')).toBeVisible();
  await page.goto('/login');
  await page.getByLabel('Email').fill(tanvi.email);
  await page.getByLabel('Password').fill(tanvi.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Electives' }).click();

  const sem = page.getByRole('region', { name: 'Semester 3 electives' });
  await expect(sem).toContainText('Choose 1 subject from each group');
  const com301 = sem.getByRole('listitem', { name: 'COM301 Marketing Management' });
  const com302 = sem.getByRole('listitem', { name: 'COM302 Advanced Accounting' });
  await expect(com302).toContainText('pass COM101 first');
  await expect(com302.getByRole('button', { name: 'Choose' })).toBeDisabled();
  await expect(com301).toContainText('40 seats left');
  await com301.getByRole('button', { name: 'Choose' }).click();
  await expect(com301).toContainText('Registered');
  await expect(com301).toContainText('39 seats left');
  await expect(sem).toContainText('1 of 1 chosen');
});

test('the office sees Tanvi has chosen and registers Asha for COM302, waiving the prerequisite', async ({ page }) => {
  await asAdmin(page);
  await openElectives(page);
  await page.getByRole('button', { name: /Open BCOM-2026 Semester 3/ }).click();
  const students = page.getByRole('region', { name: 'Students' });
  const row = students.getByRole('row', { name: 'Tanvi Joshi' });
  await expect(row).toContainText('COM301');
  await expect(row).toContainText('Complete');

  await students.getByRole('button', { name: 'Register a student' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Student').selectOption({ label: 'Asha Patil (DAC-00001)' });
  await d.getByLabel('Subject').selectOption({ label: 'COM302 · Advanced Accounting' });
  await d.getByLabel('Waive prerequisites: reason').fill('Passed COM101 at her previous college');
  await d.getByRole('button', { name: 'Register' }).click();
  await expect(d).toBeHidden();
  const asha = students.getByRole('row', { name: 'Asha Patil' });
  await expect(asha).toContainText('prerequisite waived: Passed COM101 at her previous college');
  await expect(asha).toContainText('Complete');
});
