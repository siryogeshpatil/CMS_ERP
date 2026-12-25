import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Faculty One teaches COM101 to BCOM-2026 in the "Teaching term" (a week ago to a month
// ahead) and took yesterday's lecture; COM101's syllabus has unit 1 with "Double-entry system".
// The teacher plans the term, the office returns it once and then approves it, and the lecture
// already taken is marked against the plan, which counts it as covered.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const classRow = (page: Page) => page.getByRole('row').filter({ hasText: 'COM101' }).filter({ hasText: 'Teaching term' });

async function addEntry(page: Page, e: { topic?: string; title?: string; on: string; lectures?: string; method?: string }) {
  await page.getByRole('button', { name: 'Add entry' }).click();
  const d = page.getByRole('dialog');
  if (e.topic) await d.getByLabel('Syllabus topic').selectOption({ label: e.topic });
  if (e.title) await d.getByLabel('What will be taught').fill(e.title);
  await d.getByLabel('Planned for *').fill(e.on);
  if (e.lectures) await d.getByLabel('Lectures *').fill(e.lectures);
  if (e.method) await d.getByLabel(/^How/).fill(e.method);
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
}

test('the teacher plans the term from the syllabus and submits it', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Teaching plans' }).click();
  await expect(page.getByRole('heading', { name: 'Teaching plans' })).toBeVisible();
  await expect(classRow(page)).toContainText('Not started');
  await classRow(page).getByRole('link', { name: /COM101/ }).click();
  await page.getByRole('button', { name: 'Start the plan' }).click();
  await expect(page.getByText('No entries yet.')).toBeVisible();

  await addEntry(page, { topic: 'Unit 1 · Double-entry system', on: day(-5), lectures: '2', method: 'Lecture with worked examples' });
  await addEntry(page, { title: 'Trial balance', on: day(10) });
  const first = page.getByRole('row', { name: /^Entry 1: Double-entry system/ });
  await expect(first).toContainText('Unit 1 · Accounting concepts');
  await expect(first).toContainText('Behind');
  await expect(page.getByRole('row', { name: /^Entry 2: Trial balance/ })).toContainText('Due later');
  await expect(page.getByRole('region', { name: 'Progress' })).toContainText('2 entries, 0 of 1 due so far covered, 1 behind');

  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByText('Waiting for approval')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add entry' })).toHaveCount(0);
});

test('the office returns the plan with a note, then approves the change', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Teaching plans' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Show').selectOption({ label: 'Waiting for approval' });
  await expect(classRow(page)).toContainText('Needs your decision');
  await classRow(page).getByRole('link', { name: /COM101/ }).click();
  await page.getByRole('button', { name: 'Return for changes' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('What should change').fill('Add a class test before the trial balance');
  await d.getByRole('button', { name: 'Return the plan' }).click();
  await expect(page.getByText('Returned for changes')).toBeVisible();

  // The teacher sees why, adds the class test before the trial balance and sends it again.
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Teaching plans' }).click();
  await classRow(page).getByRole('link', { name: /COM101/ }).click();
  await expect(page.getByText('Add a class test before the trial balance')).toBeVisible();
  await addEntry(page, { title: 'Class test', on: day(8) });
  await page.getByRole('button', { name: 'Move entry 3 up' }).click();
  await expect(page.getByRole('row', { name: /^Entry 2: Class test/ })).toBeVisible();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByText('Waiting for approval')).toBeVisible();

  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Teaching plans' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await classRow(page).getByRole('link', { name: /COM101/ }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/^Approved by /)).toBeVisible();
});

test('the lecture taken is marked against the plan and counts as covered', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Lectures', exact: true }).click();
  await page.getByRole('row', { name: /COM101 Lecture/ }).first().getByRole('link', { name: 'COM101 Lecture' }).click();
  const reg = page.getByRole('region', { name: 'Attendance register' });
  await reg.getByLabel('From the teaching plan').selectOption({ label: '1. Double-entry system' });
  // Students added to the class since the lecture need a mark before the register saves.
  await reg.getByRole('button', { name: 'Mark everyone present' }).click();
  await reg.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Attendance saved.')).toBeVisible();
  await expect(page.getByText('(teaching plan: Double-entry system)')).toBeVisible();

  await nav(page).getByRole('link', { name: 'Teaching plans' }).click();
  await expect(classRow(page)).toContainText('Approved');
  await expect(classRow(page)).toContainText('3 entries, 1 of 1 due so far covered');
  await classRow(page).getByRole('link', { name: /COM101/ }).click();
  await expect(page.getByRole('row', { name: /^Entry 1: Double-entry system/ })).toContainText('Covered');
  await expect(page.getByRole('button', { name: 'Revise' })).toBeVisible();
});
