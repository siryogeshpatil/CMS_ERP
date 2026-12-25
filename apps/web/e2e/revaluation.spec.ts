import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Rohan's semester 1 result (published in the exam stories) has COM101's end-semester
// paper at 37 of 100, entered by Faculty One. The group lets students ask for end-semester papers
// to be revalued; Rohan asks on his phone, the examination office records 45, and the period's
// result is revised with the higher marks.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const BATCH = 'BCOM-2026 · BCom first year 2026';

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/results');
}

test('the group lets students ask for end-semester papers to be revalued', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Exam types', exact: true }).click();
  await page.getByRole('button', { name: 'Edit End-semester exam' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Students may ask for revaluation').selectOption('true');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: /End-semester exam/ })).toContainText('Students may ask');
});

test('Rohan asks for his COM101 paper to be revalued on his phone', async ({ page }) => {
  await asRohan(page);
  const section = page.getByRole('region', { name: 'Revaluation' });
  const paper = section.getByRole('listitem', { name: 'COM101 End-semester theory' });
  await expect(paper).toContainText('37/100');
  await expect(paper).toContainText('ask by');
  // Unit tests are not revalued.
  await expect(section.getByRole('listitem', { name: /Unit test/ })).toHaveCount(0);
  await paper.getByRole('button', { name: 'Ask for revaluation' }).click();
  await paper.getByLabel('Why (optional)').fill('I answered question 5 on an extra sheet');
  await paper.getByRole('button', { name: 'Send request' }).click();
  await expect(paper).toContainText('Asked, waiting');
});

test('the examination office records the revalued marks and revises the result', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Revaluations' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const item = page.getByRole('listitem', { name: 'Rohan Deshmukh COM101' });
  await expect(item).toContainText('Original marks: 37/100 (entered by Faculty One)');
  await expect(item).toContainText('I answered question 5 on an extra sheet');
  await item.getByRole('button', { name: 'Record revalued marks' }).click();
  await item.getByLabel('Revalued marks (out of 100)').fill('45');
  await item.getByLabel('Note (optional)').fill('Extra sheet found and marked');
  await item.getByRole('button', { name: 'Save revaluation' }).click();
  await expect(item).toHaveCount(0); // no longer waiting
  await page.getByLabel('Status').selectOption('decided');
  await expect(item).toContainText('final: 45 (higher of the two)');
  await expect(page.getByText(/1 revaluation changed marks that are not in a published result yet/)).toBeVisible();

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
  await d.getByLabel('What is being corrected').fill('COM101 end-semester paper revalued for Rohan Deshmukh');
  await d.getByRole('button', { name: 'Create revision' }).click();
  await expect(d).toBeHidden();
  // Wait for the new draft revision to load before opening a student's subjects.
  await expect(page.getByRole('button', { name: 'Publish' })).toBeVisible();
  const row = page.getByRole('row', { name: /Rohan Deshmukh/ });
  await row.getByRole('button', { name: 'Subjects for Rohan Deshmukh' }).click();
  // 45 of 100 scales to 27 of 60, which passes without grace.
  await expect(page.getByRole('table', { name: 'Subjects for Rohan Deshmukh' }).getByRole('row', { name: /COM101/ })).toContainText('external 27/60');
  await page.getByRole('button', { name: 'Publish' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Reason (saved in the audit log)').fill('Revised after revaluation');
  await d.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
});

test('Rohan sees the revalued marks in his revised result', async ({ page }) => {
  await asRohan(page);
  await expect(page.getByRole('region', { name: 'Revaluation' }).getByRole('listitem', { name: 'COM101 End-semester theory' })).toContainText('Revalued: 45/100');
  await expect(page.getByRole('region', { name: 'Period 1' })).toContainText('revision 2');
});
