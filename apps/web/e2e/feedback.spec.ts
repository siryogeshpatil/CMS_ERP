import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { readXlsx } from '../../api/src/imp/xlsx';
import { E2E, signIn } from './fixtures';

// Runs after the online exam stories: Faculty One teaches COM101 to BCOM-2026, where Rohan
// Deshmukh is the one admitted student and uses the portal.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'COM101 end of term';
const COMMENT = 'More solved examples before the unit test, please.';

async function pickOption(select: ReturnType<Page['getByLabel']>, text: string) {
  await expect(select.locator('option', { hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator('option', { hasText: text }).getAttribute('value'))!);
}

test('the admin builds an end-of-term form, previews, publishes and sends it to a class', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Feedback forms', exact: true }).click();
  await page.getByRole('button', { name: 'New form' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Code').fill('END');
  await d.getByLabel('Name').fill('End of term feedback');
  await d.getByLabel('Kind').selectOption('subject');
  await d.getByLabel('Fewest answers before results show').fill('1');
  await d.getByLabel('And at least this % of the class').fill('0');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'End of term feedback' })).toBeVisible();

  await page.getByRole('button', { name: 'Add question' }).click();
  const q1 = page.getByRole('group', { name: 'Question 1' });
  await q1.getByRole('textbox', { name: 'Question 1 text' }).fill('The subject was taught well');
  // The rating counts towards indirect attainment of CO1.
  await q1.getByRole('textbox', { name: 'Question 1 course outcome' }).fill('CO1');
  await page.getByRole('button', { name: 'Add question' }).click();
  const q2 = page.getByRole('group', { name: 'Question 2' });
  await q2.getByRole('textbox', { name: 'Question 2 text' }).fill('What should change?');
  await q2.getByLabel('Type').selectOption('long');
  await q2.getByLabel('Required').uncheck();
  // A follow-up asked only of students who rate the teaching poor.
  await page.getByRole('button', { name: 'Add question' }).click();
  const q3 = page.getByRole('group', { name: 'Question 3' });
  await q3.getByRole('textbox', { name: 'Question 3 text' }).fill('What made it hard to follow?');
  await q3.getByLabel('Type').selectOption('long');
  await q3.getByLabel('Show').selectOption({ label: 'Only if Q01 (The subject was taught well) is answered…' });
  await q3.getByRole('group', { name: 'Answers to Q01 that show question' }).getByRole('checkbox', { name: 'Poor' }).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(q1.getByRole('textbox', { name: 'Question 1 course outcome' })).toHaveValue('CO1');

  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('radio', { name: 'Excellent' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'What made it hard to follow?' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Poor' }).check();
  await expect(page.getByRole('textbox', { name: 'What made it hard to follow?' })).toBeVisible();
  await page.getByRole('radio', { name: 'Excellent' }).check();
  await expect(page.getByRole('textbox', { name: 'What made it hard to follow?' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to editing' }).click();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Version 1 is published.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change the form' })).toBeVisible();

  await nav(page).getByRole('link', { name: 'Feedback', exact: true }).click();
  await page.getByRole('button', { name: 'Send a form' }).click();
  const s = page.getByRole('dialog');
  await pickOption(s.getByLabel('Form'), 'End of term feedback');
  await pickOption(s.getByLabel('Class'), 'BCOM-2026');
  await pickOption(s.getByLabel('About'), 'COM101 · Faculty One');
  await s.getByLabel('Title').fill(TITLE);
  await s.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Details' })).toContainText('0 of 1');
  await expect(page.getByRole('region', { name: 'Details' })).toContainText('Automatic, 24 hours before closing');
  await expect(page.getByRole('region', { name: 'Results' })).toContainText('0 of 1 students have answered');
  // A reminder goes to whoever has not answered; the office sees only how many.
  await page.getByRole('button', { name: 'Remind students who have not answered' }).click();
  await expect(page.getByRole('status')).toContainText('Reminded 1 student who had not answered.');
  await expect(page.getByRole('region', { name: 'Details' })).toContainText('1 student · by');
  await page.getByRole('button', { name: 'Remind students who have not answered' }).click();
  await expect(page.getByText('A reminder was sent less than a day ago')).toBeVisible();
});

test('the student gives feedback once, in confidence, from a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Feedback to give: 1 form open' })).toBeVisible();
  await page.goto('/portal/notifications');
  await expect(page.getByText(`Reminder: feedback ${TITLE}`)).toBeVisible();
  await page.goto('/portal');
  await page.getByRole('link', { name: 'Feedback to give: 1 form open' }).click();
  await page.getByRole('region', { name: 'To give' }).getByRole('link', { name: new RegExp(TITLE) }).click();
  await expect(page.getByText('Your teachers cannot see who answered')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Answer 1 more required question' })).toBeDisabled();
  await page.getByRole('radio', { name: 'Poor' }).check();
  await expect(page.getByRole('button', { name: 'Answer 1 more required question' })).toBeDisabled();
  await page.getByRole('radio', { name: 'Excellent' }).check();
  // The follow-up for a poor rating is no longer asked.
  await expect(page.getByRole('textbox', { name: 'What made it hard to follow?' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'What should change?' }).fill(COMMENT);
  await page.getByRole('button', { name: 'Send feedback' }).click();
  await expect(page.getByRole('region', { name: 'Receipt' })).toContainText('Thank you');
  await page.getByRole('link', { name: 'Feedback', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Given and closed' })).toContainText('Given');
});

test('the admin approves the comment without seeing who wrote it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Feedback comments', exact: true }).click();
  const c = page.getByRole('listitem', { name: COMMENT });
  await expect(c).toContainText(TITLE);
  await expect(c).not.toContainText('Rohan');
  await c.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('listitem', { name: COMMENT })).toHaveCount(0);
});

test('the teacher sees the results of their own feedback', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Feedback', exact: true }).click();
  await page.getByRole('link', { name: TITLE }).click();
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results).toContainText('1 of 1 students answered (100%)');
  await expect(results.getByRole('listitem', { name: 'The subject was taught well' })).toContainText('Average 5');
  await expect(results.getByRole('region', { name: 'Comments' })).toContainText(COMMENT);
  await expect(page.getByRole('button', { name: 'Close now' })).toHaveCount(0);

  // The same form's results term by term, to compare with earlier terms.
  const byTerm = page.getByRole('region', { name: 'Term by term' });
  await byTerm.getByRole('button', { name: 'Compare terms' }).click();
  const table = byTerm.getByRole('table', { name: 'Results by term' });
  await expect(table.getByRole('columnheader').nth(1)).toContainText('1 of 1 answered');
  await expect(table.getByRole('row', { name: /The subject was taught well/ }).getByRole('cell').first()).toHaveText('5');

  // The results download for a department meeting, with the approved comment and no names.
  const download = page.waitForEvent('download');
  await results.getByRole('link', { name: 'Excel' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^feedback-.+\.xlsx$/);
  const wb = readXlsx(readFileSync(await file.path()));
  const rows = wb.sheets[0].rows;
  expect(rows.find((r) => r[1] === 'The subject was taught well')?.[4]).toBe(5);
  expect(rows.some((r) => r[2] === 'Comment' && r[5] === COMMENT)).toBe(true);
  expect(JSON.stringify(rows)).not.toContain('Rohan');
  const pdf = page.waitForEvent('download');
  await results.getByRole('link', { name: 'PDF' }).click();
  expect(readFileSync(await (await pdf).path(), 'latin1')).toContain('Feedback results');
});
