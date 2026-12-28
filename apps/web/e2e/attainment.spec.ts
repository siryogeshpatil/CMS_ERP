import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the alumni stories. BCOM 2026 has CO1 of COM101 mapped to PO1 (strength 3) and PO2
// (strength 1), and Rohan's approved COM101 marks: 32 of 40 in Unit test 1 and 37 of 100 in the
// end-semester theory paper. The IQAC office sets the attainment rules; Faculty One maps the unit
// test to CO1, which Rohan attains; the office records indirect attainment of PO1 from the exit
// survey and sees PO1 blend direct and indirect 80:20.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

test('the office sets the attainment rules for the college', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Attainment rules' }).click();
  await expect(page.getByRole('heading', { name: 'Attainment rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'Attainment rules' });
  await expect(form).toContainText('No rules are set yet');
  await expect(form.getByLabel('Marks a student needs to attain an outcome (%)')).toHaveValue('60');
  await expect(form.getByLabel('Level 3: students attaining (%)')).toHaveValue('80');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toContainText('Saved');
  await expect(form).not.toContainText('No rules are set yet');
});

test('Faculty One maps the unit test to CO1 and sees it attained', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'CO attainment' }).click();
  const row = page.getByRole('row', { name: 'COM101 2026-27' });
  await expect(row).toContainText('0 of 2');
  await expect(row).toContainText('Needs mapping');
  await row.getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'COM101 · Financial Accounting' })).toBeVisible();
  const outcomes = page.getByRole('region', { name: 'Attainment' });
  await expect(outcomes.getByRole('row', { name: 'CO1' })).toContainText('Not assessed yet');

  // The tick saves straight away, and shows once the server has the mapping.
  await page.getByRole('checkbox', { name: 'Unit test 1 assesses CO1' }).click();
  await expect(page.getByRole('checkbox', { name: 'Unit test 1 assesses CO1' })).toBeChecked();
  // 32 of 40 is 80%, above the 60% target: one student of one attains, which is level 3.
  const co1 = outcomes.getByRole('row', { name: 'CO1' });
  await expect(co1).toContainText('1 (100%)');
  await expect(co1).toContainText('Level 3');
});

test('the office blends internal and external attainment 40:60, and course-end surveys 20%', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Attainment rules' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'Attainment rules' });
  await form.getByLabel('Weight of internal attainment').fill('40');
  await form.getByLabel('Weight of external attainment').fill('60');
  await form.getByLabel('Weight of direct attainment in CO attainment (%)').fill('80');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toContainText('Saved');
  await expect(form.getByLabel('Weight of external attainment')).toHaveValue('60');

  await nav(page).getByRole('link', { name: 'CO attainment' }).click();
  await page.getByRole('row', { name: 'COM101 2026-27' }).getByRole('link').click();
  const outcomes = page.getByRole('region', { name: 'Attainment' });
  await expect(outcomes).toContainText('Levels are worked out for each head and blended');
  await expect(outcomes.getByRole('columnheader', { name: 'internal (40)' })).toBeVisible();
  // CO1 is assessed only by the internal unit test, so it takes the internal level.
  const co1 = outcomes.getByRole('row', { name: 'CO1' });
  await expect(co1).toContainText('Level 3 · 1 of 1');
  await expect(co1).toContainText('Level 3');
  // No course-end survey asks about CO1 yet, so its direct level stands.
  await expect(outcomes).toContainText('CO levels blend direct attainment 80% with course-end surveys 20%');
  await expect(co1).toContainText('No survey results');
});

test('Faculty One counts the 2027-28 online quiz by its questions\' outcome tags', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'CO attainment' }).click();
  await page.getByRole('row', { name: 'COM101 2027-28' }).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'COM101 · Financial Accounting' })).toBeVisible();
  const quiz = page.getByRole('row', { name: 'Online quiz 1' });
  // Only the online exam offers the choice.
  await expect(page.getByRole('row', { name: 'End-semester theory' }).getByRole('checkbox', { name: 'Count by question tags' })).toHaveCount(0);
  await quiz.getByRole('checkbox', { name: 'Count by question tags' }).click();
  await expect(quiz).toContainText('By the outcomes tagged on its questions');
  await page.reload();
  await expect(page.getByRole('row', { name: 'Online quiz 1' }).getByRole('checkbox', { name: 'Count by question tags' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Online quiz 1 assesses CO1' })).toHaveCount(0);
});

test('the office records the exit survey and sees PO attainment', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'PO attainment' }).click();
  await page.getByLabel('Programme and year').selectOption({ label: 'BCOM 2026 · 2026-27' });
  const po1 = page.getByRole('row', { name: 'PO1' });
  // Direct: CO1 at level 3 is the only CO mapped to PO1.
  await expect(po1).toContainText('3');
  await po1.getByRole('button', { name: 'Indirect' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Level').fill('2');
  await d.getByLabel('Source').fill('Programme exit survey 2026-27');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  // 0.8 × 3 + 0.2 × 2
  await expect(po1).toContainText('Programme exit survey 2026-27');
  await expect(po1).toContainText('2.8');
  await expect(page.getByRole('region', { name: 'Course outcomes by subject' })).toContainText('CO1: 3');
});

test('the office freezes 2026-27 for accreditation, then unfreezes it with a reason', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'PO attainment' }).click();
  await page.getByLabel('Programme and year').selectOption({ label: 'BCOM 2026 · 2026-27' });
  const freezing = page.getByRole('region', { name: 'Freezing for accreditation' });
  await freezing.getByRole('button', { name: 'Freeze this year' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Reason (optional)').fill('NBA SAR 2027');
  await d.getByRole('button', { name: 'Freeze' }).click();
  await expect(d).toBeHidden();
  await expect(freezing).toContainText('Frozen for accreditation');
  await expect(freezing).toContainText('(NBA SAR 2027)');
  const po1 = page.getByRole('row', { name: 'PO1' });
  await expect(po1).toContainText('2.8');
  // Indirect levels are locked while frozen.
  await expect(po1.getByRole('button', { name: 'Indirect' })).toHaveCount(0);
  await freezing.getByRole('button', { name: 'Show live figures' }).click();
  await expect(freezing).toContainText('You are seeing live figures');
  await freezing.getByRole('button', { name: 'Unfreeze' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Why unfreeze?').fill('Revaluation results to add');
  await d.getByRole('button', { name: 'Unfreeze' }).click();
  await expect(d).toBeHidden();
  await expect(freezing.getByRole('button', { name: 'Freeze this year' })).toBeVisible();
  await expect(po1.getByRole('button', { name: 'Indirect' })).toBeVisible();
});

test('Faculty One splits the 2027-28 end-semester paper into questions, then puts it back', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'CO attainment' }).click();
  await page.getByRole('row', { name: 'COM101 2027-28' }).getByRole('link').click();
  const paper = page.getByRole('row', { name: 'End-semester theory' });
  await paper.getByRole('button', { name: 'Split into questions' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Question 1 marks').fill('60');
  await d.getByRole('checkbox', { name: 'Question 1 assesses CO1' }).check();
  await d.getByRole('button', { name: 'Add a question' }).click();
  await d.getByLabel('Question 2 marks').fill('40');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(paper).toContainText('By question: Q1 (60) CO1 · Q2 (40) no outcome');
  await expect(page.getByRole('checkbox', { name: 'End-semester theory assesses CO1' })).toHaveCount(0);

  // Too many marks for one question is refused.
  await paper.getByRole('button', { name: 'Edit questions' }).click();
  await d.getByLabel('Question 2 marks').fill('100');
  await d.getByLabel('Question 1 marks').fill('120');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Use the whole assessment' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'End-semester theory assesses CO1' })).toBeVisible();
});
