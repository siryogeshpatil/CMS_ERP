import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the grade cards. The IQAC office sets up an AQAR with two figures the system can work
// out (students admitted and the pass percentage), links them to the data on the published
// manual, fills them for 2026-27 and downloads the year's data as Excel and PDF.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';

test('the office links AQAR metrics to the data on a published manual', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Frameworks' }).click();
  await page.getByRole('button', { name: 'New framework' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Used by').selectOption({ label: 'Every institution of the group' });
  await d.getByLabel('Code').fill('AQAR');
  await d.getByLabel('Name').fill('Annual Quality Assurance Report');
  await d.getByLabel('Accrediting body').fill('NAAC');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await page.getByRole('row', { name: 'AQAR' }).getByRole('link', { name: 'AQAR' }).click();
  await page.getByRole('button', { name: 'New version' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Label').fill('2026-27 format');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'AQAR · 2026-27 format' })).toBeVisible();

  await page.getByRole('button', { name: 'Add criterion' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('2');
  await d.getByLabel('Title').fill('Teaching-Learning and Evaluation');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const c2 = page.getByRole('region', { name: 'Criterion 2', exact: true });
  for (const [code, title, type] of [
    ['2.1.1', 'Students enrolled during the year', 'Number'],
    ['2.6.3', 'Pass percentage of students', 'Percentage'],
  ]) {
    await c2.getByRole('button', { name: 'Add metric' }).click();
    d = page.getByRole('dialog');
    await d.getByLabel('Code').fill(code);
    await d.getByRole('textbox', { name: 'Metric *' }).fill(title);
    await d.getByRole('combobox', { name: 'Value *' }).selectOption({ label: type });
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(d).toBeHidden();
  }
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published and frozen')).toBeVisible();

  // Frozen, but the data source can still be linked; only sources of the right kind are offered.
  const pass = page.getByLabel('Data source for 2.6.3');
  await expect(pass.getByRole('option', { name: 'Students admitted', exact: true })).toHaveCount(0);
  await pass.selectOption({ label: 'Pass percentage' });
  await expect(pass).toHaveValue('results.pass_percent');
  await page.getByLabel('Data source for 2.1.1').selectOption({ label: 'Students admitted' });
  await expect(page.getByLabel('Data source for 2.1.1')).toHaveValue('students.admitted');
});

test('the office fills the AQAR from data and downloads it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Accreditation data' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Framework version').selectOption({ label: 'AQAR · 2026-27 format' });
  await page.getByLabel('Academic year').selectOption({ label: '2026-27' });
  const enrolled = page.getByRole('listitem', { name: 'Metric 2.1.1' });
  await expect(enrolled).toContainText('No value');

  await page.getByRole('button', { name: 'Fill from data' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Filled' })).toContainText('Filled 2 metrics from data as drafts');
  await expect(enrolled).toContainText('Draft');
  await expect(enrolled).toContainText(/Filled from data on .*: Students admitted, 2026-27\. \d+ enrolments admitted between/);
  const pass = page.getByRole('listitem', { name: 'Metric 2.6.3' });
  await expect(pass).toContainText(/\d+(\.\d+)?%/);
  await expect(pass).toContainText(/\d+ passed of \d+ results/);

  // A finalised figure is left alone by the next fill.
  await enrolled.getByRole('button', { name: 'Finalise' }).click();
  // Wait for the finalise to be saved: "Final" alone also matches the Finalise button's own text.
  await expect(enrolled.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await page.getByRole('button', { name: 'Fill from data' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Filled' })).toContainText('Filled 1 metric from data');
  await expect(page.getByRole('status').filter({ hasText: 'Filled' })).toContainText('2.1.1 was left as it is: its value is final');

  let wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Excel' }).click();
  let file = await wait;
  expect(file.suggestedFilename()).toBe('annual-quality-assurance-report-2026-27-format-demo-arts-and-commerce-college-2026-27.xlsx');
  expect(readFileSync(await file.path()).subarray(0, 2).toString()).toBe('PK');
  wait = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  file = await wait;
  const pdf = readFileSync(await file.path());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.toString('latin1')).toContain('(2.1.1) Tj');
});
