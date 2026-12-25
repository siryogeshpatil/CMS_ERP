import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last, after the revaluation stories. Rohan passed COM101 with 45 of 100 on the end-semester
// paper (after revaluation). The group lets students take end-semester papers again; the office
// opens a round, Rohan registers on his phone to improve COM101, Faculty One (who teaches it)
// enters 55, the office approves and revises the result, and the better marks count.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const BATCH = 'BCOM-2026 · BCom first year 2026';
const ROUND = 'Re-exam, June 2027';
const inDays = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/results');
}

async function openRound(page: Page, institution: boolean) {
  await nav(page).getByRole('link', { name: 'Re-exams' }).click();
  await expect(page.getByRole('heading', { name: 'Re-exams' })).toBeVisible();
  if (institution) await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('list', { name: 'Rounds' }).getByRole('button', { name: new RegExp(ROUND) }).click();
}

test('the group lets students take end-semester papers again, and the office opens a round', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Exam types', exact: true }).click();
  await page.getByRole('button', { name: 'Edit End-semester exam' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Students may take this again').selectOption('true');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /End-semester exam/ })).toContainText('Can be taken again');

  await nav(page).getByRole('link', { name: 'Re-exams' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Round name').fill(ROUND);
  await page.getByLabel('Last day to register').fill(inDays(10));
  await page.getByRole('button', { name: 'Open round' }).click();
  const round = page.getByRole('list', { name: 'Rounds' }).getByRole('button', { name: new RegExp(ROUND) });
  await expect(round).toContainText('Registration open until');
  await expect(round).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Register everyone who failed' }).click();
  await expect(page.getByText(/Registered \d+ failed papers?\.|Everyone who failed a paper is already registered\./)).toBeVisible();
});

test('Rohan registers on his phone to improve COM101', async ({ page }) => {
  await asRohan(page);
  const section = page.getByRole('region', { name: 'Re-exams' });
  await expect(section).toContainText(`${ROUND}: register by`);
  const paper = section.getByRole('list', { name: 'Papers you can take again' }).getByRole('listitem', { name: 'COM101 End-semester theory' });
  await expect(paper).toContainText('Improvement');
  await paper.getByRole('button', { name: 'Register' }).click();
  const mine = section.getByRole('list', { name: 'Your registrations' }).getByRole('listitem', { name: 'COM101 End-semester theory' });
  await expect(mine).toContainText('Improvement: COM101');
  await expect(mine).toContainText('Registered');
  await expect(paper).toHaveCount(0);
});

test('Faculty One, who teaches COM101, enters the marks', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await openRound(page, false);
  await expect(page.getByRole('button', { name: 'Register everyone who failed' })).toHaveCount(0);
  const item = page.getByRole('listitem', { name: 'Rohan Deshmukh COM101' });
  await expect(item).toContainText('Improvement');
  await expect(item).toContainText('Original marks: 37/100');
  await item.getByRole('button', { name: 'Enter marks' }).click();
  await item.getByLabel('Marks (out of 100)').fill('55');
  await item.getByRole('button', { name: 'Save marks' }).click();
  await expect(item).toContainText('Marks waiting for approval');
  await expect(item).toContainText('this attempt: 55/100 (entered by Faculty One)');
  await expect(item.getByRole('button', { name: 'Approve marks' })).toHaveCount(0);
});

test('the office approves the marks and revises the result', async ({ page }) => {
  await asAdmin(page);
  await openRound(page, true);
  const item = page.getByRole('listitem', { name: 'Rohan Deshmukh COM101' });
  await item.getByRole('button', { name: 'Approve marks' }).click();
  await expect(item).toContainText('Approved');
  await expect(item).toContainText('result not revised yet');
  await expect(page.getByText(/approved attempts? (is|are) not in a published result yet/)).toBeVisible();

  await nav(page).getByRole('link', { name: 'Results', exact: true }).click();
  await expect(page).toHaveURL(/\/results(\?|$)/);
  await expect(async () => {
    await page.getByLabel('Batch').selectOption({ label: BATCH }, { timeout: 2000 });
    await page.getByLabel('Academic year').selectOption({ label: '2026-27' }, { timeout: 2000 });
    await expect(page).toHaveURL(/\/results\?batchId=.+&academicYearId=.+/, { timeout: 2000 });
  }).toPass();
  await page.getByRole('link', { name: 'Period 1', exact: true }).first().click();
  await page.getByRole('button', { name: 'Revise' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('What is being corrected').fill('Re-exam, June 2027: improvement marks');
  await d.getByRole('button', { name: 'Create revision' }).click();
  await expect(d).toBeHidden();
  // Wait for the new draft revision to load before opening a student's subjects.
  await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible();
  const row = page.getByRole('row', { name: /Rohan Deshmukh/ });
  await row.getByRole('button', { name: 'Subjects for Rohan Deshmukh' }).click();
  // Best of 45 and 55: 55 of 100 scales to 33 of 60.
  await expect(page.getByRole('table', { name: 'Subjects for Rohan Deshmukh' }).getByRole('row', { name: /COM101/ })).toContainText('external 33/60');
  await page.getByRole('button', { name: 'Publish' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Reason (saved in the audit log)').fill('Revised after the June re-exams');
  await d.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
});

test('Rohan sees his improvement marks in the revised result', async ({ page }) => {
  await asRohan(page);
  const mine = page.getByRole('region', { name: 'Re-exams' }).getByRole('list', { name: 'Your registrations' }).getByRole('listitem', { name: 'COM101 End-semester theory' });
  await expect(mine).toContainText('Marks: 55/100');
  await expect(page.getByRole('region', { name: 'Period 1' })).toContainText('revision 3');
});
