import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the attendance stories: BCOM 2026 (regulation CBCS 2026: internal and external heads,
// pass at 40% each, grace up to 5 marks) has batch BCOM-2026 with Rohan Deshmukh admitted and
// Asha Patil detained. Faculty One teaches COM101 in the "Teaching term".
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const BATCH = 'BCOM-2026 · BCom first year 2026';

async function pickOption(select: ReturnType<Page['getByLabel']>, text: string) {
  await expect(select.locator('option', { hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator('option', { hasText: text }).getAttribute('value'))!);
}

async function chooseBatchYear(page: Page, path: '/marks' | '/results') {
  // Wait for the new page first: picking on the page being left would send its own address change after the navigation.
  await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
  // The choice is kept in the address, so a page that re-renders while loading keeps it.
  await expect(async () => {
    await page.getByLabel('Batch').selectOption({ label: BATCH }, { timeout: 2000 });
    await page.getByLabel('Academic year').selectOption({ label: '2026-27' }, { timeout: 2000 });
    await expect(page).toHaveURL(new RegExp(`${path}\\?batchId=.+&academicYearId=.+`), { timeout: 2000 });
  }).toPass();
}

test('the admin sets up exam types, the approval chain and approved schemes for semester 1', async ({ page }) => {
  await asAdmin(page);

  await nav(page).getByRole('link', { name: 'Exam types', exact: true }).click();
  for (const [code, name, head] of [['UT', 'Unit test', 'internal'], ['ESE', 'End-semester exam', 'external']]) {
    await page.getByRole('button', { name: 'New exam type' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
    await d.getByRole('textbox', { name: 'Code *', exact: true }).fill(code);
    await d.getByRole('textbox', { name: 'Name *', exact: true }).fill(name);
    await d.getByLabel('Counts towards (head)').fill(head);
    await d.getByLabel('Mode').selectOption('offline');
    await d.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }

  // This college has no separate reviewer: the teacher submits and the examination office approves.
  await nav(page).getByRole('link', { name: 'Exam settings', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByLabel('Approval chain')).toBeEnabled();
  await expect(page.getByLabel('Approval chain')).toHaveValue('true');
  await page.getByLabel('Approval chain').selectOption('false');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  for (const subject of ['COM101 · Financial Accounting', 'COM102 · Business Economics']) {
    await nav(page).getByRole('link', { name: 'Assessment schemes', exact: true }).click();
    await page.getByRole('button', { name: 'New scheme' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
    await pickOption(d.getByLabel('Subject'), subject);
    await d.getByLabel('Academic year').selectOption({ label: '2026-27' });
    // The heads start from the regulation's passing rules.
    await expect(d.getByLabel('Heads')).toHaveValue(/"internal"/);
    await expect(d.getByLabel('Heads')).toHaveValue(/"external"/);
    await d.getByLabel('Heads').fill(JSON.stringify({ internal: { formula: 'sum', outOf: 40 }, external: { formula: 'scaled', outOf: 60 } }));
    await d.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('heading', { name: subject })).toBeVisible();
    await expect(page.getByText('"internal" has no components')).toBeVisible();

    for (const [type, name, max] of [['UT · Unit test', 'Unit test 1', '40'], ['ESE · End-semester exam', 'End-semester theory', '100']]) {
      await page.getByRole('button', { name: 'Add exam' }).click();
      const c = page.getByRole('dialog');
      await pickOption(c.getByLabel('Exam type'), type);
      await c.getByLabel('Name').fill(name);
      await c.getByLabel('Maximum marks').fill(max);
      await c.getByRole('button', { name: 'Save' }).click();
      await expect(c).toBeHidden();
    }
    await expect(page.getByText('Before this scheme can be approved')).toHaveCount(0);
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('button', { name: 'Retire' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add exam' })).toHaveCount(0);
  }

  // Faculty One also teaches COM102 this term.
  await nav(page).getByRole('link', { name: 'Timetable', exact: true }).click();
  await pickOption(page.getByLabel('Term'), 'Teaching term');
  await page.getByLabel('Batch').selectOption({ label: BATCH });
  await page.getByRole('button', { name: 'Assign a teacher' }).click();
  const a = page.getByRole('dialog');
  await pickOption(a.getByLabel('Subject'), 'COM102');
  await a.getByLabel('Teacher').selectOption({ label: 'Faculty One' });
  await a.getByRole('button', { name: 'Assign' }).click();
  await expect(a).toBeHidden();
});

test('the teacher enters and submits marks for the subjects they teach', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Marks', exact: true }).click();
  await chooseBatchYear(page, '/marks');

  const marks: [string, string][] = [
    ['COM101 Unit test 1', '32'],
    ['COM101 End-semester theory', '37'], // 22.2 of 60 is short of 24: grace makes up the difference
    ['COM102 Unit test 1', '36'],
    ['COM102 End-semester theory', '85'],
  ];
  for (const [exam, value] of marks) {
    await page.getByRole('button', { name: `Start entry for ${exam}` }).click();
    await expect(page.getByRole('heading', { name: exam.replace(' ', ' · ') })).toBeVisible();
    await expect(page.getByText('Rohan Deshmukh')).toBeVisible();
    await expect(page.getByText('Asha Patil')).toHaveCount(0); // detained, so not examined
    await page.getByLabel('Attendance for Rohan Deshmukh').selectOption('present');
    await page.getByLabel('Marks for Rohan Deshmukh').fill(value);
    await page.getByRole('button', { name: 'Save marks' }).click();
    await expect(page.getByText('Marks saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('Submitted', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save marks' })).toHaveCount(0);
    // The teacher who entered the marks cannot approve them.
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Marks', exact: true }).first().click();
    await chooseBatchYear(page, '/marks');
  }
});

test('the examination office approves the marks, computes and publishes the results', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Marks', exact: true }).click();
  await chooseBatchYear(page, '/marks');
  for (const exam of ['COM101 Unit test 1', 'COM101 End-semester theory', 'COM102 Unit test 1', 'COM102 End-semester theory']) {
    await page.getByRole('link', { name: `Open sheet for ${exam}` }).click();
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('Approved', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'History' })).toContainText('Faculty One');
    await page.getByRole('link', { name: 'Marks', exact: true }).first().click();
    await chooseBatchYear(page, '/marks');
  }

  await nav(page).getByRole('link', { name: 'Results', exact: true }).click();
  await chooseBatchYear(page, '/results');
  await page.getByLabel('Period (semester or year)').fill('1');
  await page.getByRole('button', { name: 'Compute results' }).click();
  await expect(page.getByRole('heading', { name: 'BCOM-2026 · Period 1 results' })).toBeVisible();
  await expect(page.getByText('1 students · 1 pass · 0 ATKT · 0 fail')).toBeVisible();
  const rohan = page.getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(rohan).toContainText('Pass');
  // COM101: 32 + 22 + 2 grace = 56 (B, 6 points); COM102: 36 + 51 = 87 (A+, 9 points); SGPA 7.5.
  await expect(rohan).toContainText('7.5');
  await rohan.getByRole('button', { name: 'Subjects for Rohan Deshmukh' }).click();
  const subjects = page.getByRole('table', { name: 'Subjects for Rohan Deshmukh' });
  await expect(subjects.getByRole('row', { name: /COM101/ })).toContainText('B (6)');
  await expect(subjects.getByRole('row', { name: /COM101/ })).toContainText('external 22/60');
  await expect(subjects.getByRole('row', { name: /COM102/ })).toContainText('A+ (9)');

  await page.getByRole('button', { name: 'Publish' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Reason (saved in the audit log)').fill('Semester 1 results approved by the principal');
  await d.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revise' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recompute' })).toHaveCount(0);
});
