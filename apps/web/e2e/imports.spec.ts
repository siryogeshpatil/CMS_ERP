import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { readCsv, writeCsv } from '../../api/src/imp/csv';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../../api/src/imp/xlsx';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the workflow stories. The 2027-28 COM101 scheme (online-exams stories) has an offline
// "End-semester theory" exam out of 100 with no marks yet; Faculty One teaches COM101 to BCOM-2026,
// where Asha Patil is now the one active student (Rohan Deshmukh has graduated). COM101's syllabus has unit 1.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const BATCH = 'BCOM-2026 · BCom first year 2026';
const YEAR = '2027-28';
const EXAM = 'COM101 End-semester theory';
const SUBJECT = 'COM101 · Financial Accounting';

async function pickOption(select: ReturnType<Page['getByLabel']>, text: string) {
  await expect(select.locator('option', { hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator('option', { hasText: text }).getAttribute('value'))!);
}

/** Downloads the template from the open import dialog. */
async function downloadTemplate(page: Page): Promise<Workbook> {
  const download = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('link', { name: 'Download the template' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/);
  return readXlsx(readFileSync(await file.path()));
}

/** Saves the template with one sheet's rows replaced, as someone filling it in would, and picks it in the dialog. */
async function attach(page: Page, wb: Workbook, sheet: string, rows: Cell[][], name: string) {
  const file = path.join(tmpdir(), `${Date.now()}-${name}`);
  writeFileSync(file, writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === sheet ? rows : s.rows }))));
  await page.getByRole('dialog').getByLabel('Filled-in template').setInputFiles({ name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: readFileSync(file) });
  await page.getByRole('dialog').getByRole('button', { name: 'Check file' }).click();
}

test('a teacher imports marks from Excel: errors first, then a clean file', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Marks', exact: true }).click();
  await expect(page).toHaveURL(/\/marks(\?|$)/);
  await expect(async () => {
    await page.getByLabel('Batch').selectOption({ label: BATCH }, { timeout: 2000 });
    await page.getByLabel('Academic year').selectOption({ label: YEAR }, { timeout: 2000 });
    await expect(page).toHaveURL(/\/marks\?batchId=.+&academicYearId=.+/, { timeout: 2000 });
  }).toPass();
  await page.getByRole('button', { name: `Start entry for ${EXAM}` }).click();
  await expect(page.getByRole('heading', { name: EXAM.replace(' ', ' · ') })).toBeVisible();

  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import marks from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const [head, ...roster] = wb.sheets[0].rows;
  const asha = roster.find((r) => r[1] === 'Asha Patil')!;
  expect(asha[5]).toBe(100);
  // Every student on the sheet needs a row: Asha sat the exam, anyone else is marked absent.
  const filled = (marks: Cell): Cell[][] => [
    head,
    ...roster.map((r) => (r === asha ? [...r.slice(0, 6), 'P', marks, ''] : [...r.slice(0, 6), 'AB', null, 'Did not sit the exam'])),
  ];
  const n = roster.length;
  const rowsText = `${n} ${n === 1 ? 'row' : 'rows'}`;
  await attach(page, wb, 'Marks', filled(120), 'ese-marks.xlsx');
  await expect(d.getByText('Nothing has been saved.')).toBeVisible();
  const problems = d.getByRole('region', { name: 'Problems' });
  await expect(problems.getByRole('row', { name: new RegExp(`Row ${roster.indexOf(asha) + 2}`) })).toContainText('Total Marks');
  await expect(problems).toContainText('Must be from 0 to 100');
  await expect(d.getByRole('link', { name: 'download the error report' })).toBeVisible();
  await expect(d.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);

  await d.getByRole('button', { name: 'Upload another file' }).click();
  await attach(page, wb, 'Marks', filled(64.5), 'ese-marks-fixed.xlsx');
  await expect(d.getByText(`ese-marks-fixed.xlsx: ${rowsText}, no problems.`)).toBeVisible();
  await expect(d.getByRole('region', { name: 'Preview' })).toContainText('Asha Patil');
  await d.getByRole('button', { name: `Import ${rowsText}` }).click();
  await expect(d.getByText(`Imported ${rowsText} from ese-marks-fixed.xlsx.`)).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByLabel('Marks for Asha Patil')).toHaveValue(/^64\.50?$/);
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Imported from ese-marks-fixed.xlsx');

  // A correction typed into the CSV version of the sheet, as someone without Excel would.
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const csvDownload = page.waitForEvent('download');
  await d.getByRole('link', { name: 'its main sheet as CSV' }).click();
  const csvFile = await csvDownload;
  expect(csvFile.suggestedFilename()).toMatch(/\.csv$/);
  const [csvHead, ...csvRows] = readCsv(readFileSync(await csvFile.path()), 'Marks').sheets[0].rows;
  expect(csvRows.find((r) => r[1] === 'Asha Patil')![7]).toMatch(/^64\.50?$/);
  await d.getByLabel('Filled-in template').setInputFiles({
    name: 'ese-marks-correction.csv',
    mimeType: 'text/csv',
    buffer: writeCsv([csvHead, ...csvRows.map((r) => (r[1] === 'Asha Patil' ? [...r.slice(0, 7), '66', 'Rechecked'] : r))]),
  });
  await d.getByRole('button', { name: 'Check file' }).click();
  await expect(d.getByText(`ese-marks-correction.csv: ${rowsText}, no problems.`)).toBeVisible();
  await d.getByRole('button', { name: `Import ${rowsText}` }).click();
  await expect(d.getByText(`Imported ${rowsText} from ese-marks-correction.csv.`)).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByLabel('Marks for Asha Patil')).toHaveValue(/^66(\.00?)?$/);
});

test('a teacher imports questions into the bank from Excel', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Question bank', exact: true }).click();
  await expect(page).toHaveURL(/\/question-bank/);
  await pickOption(page.getByLabel('Subject'), SUBJECT);
  await expect(page).toHaveURL(/subjectId=/);
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  const wb = await downloadTemplate(page);
  expect(wb.sheets.map((s) => s.name)).toEqual(['Questions', 'Allowed values', '_meta']);
  const head = wb.sheets[0].rows[0];
  const row = (v: Record<string, Cell>) => head.map((h) => v[String(h)] ?? null);
  const rows = [
    head,
    row({ 'Unit No': 1, 'Question Text': 'Goods withdrawn by the owner are debited to which account?', 'Question Type': 'MCQ', 'Option A': 'Drawings', 'Option B': 'Purchases', 'Option C': 'Sales', 'Correct Answer': 'A', 'Maximum Marks': 2, 'Difficulty Level': 'Easy' }),
    row({ 'Unit No': 1, 'Question Text': 'Depreciation is a non-cash expense.', 'Question Type': 'TF', 'Correct Answer': 'TRUE', 'Maximum Marks': 1, 'Difficulty Level': 'Easy', 'Bloom Level': 'Remember' }),
  ];
  await attach(page, wb, 'Questions', rows, 'unit-1-questions.xlsx');
  await expect(d.getByText('unit-1-questions.xlsx: 2 rows, no problems.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(d.getByText('Imported 2 rows from unit-1-questions.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByText('Goods withdrawn by the owner are debited to which account?')).toBeVisible();
  await expect(page.getByText('Depreciation is a non-cash expense.')).toBeVisible();
});

test('the office imports a new student into a batch', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Batches', exact: true }).click();
  await page.getByRole('row', { name: /BCOM-2026/ }).getByRole('link', { name: 'Divisions' }).click();
  await expect(page.getByRole('heading', { name: BATCH })).toBeVisible();
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import students from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const head = wb.sheets[0].rows[0];
  const row = (v: Record<string, Cell>) => head.map((h) => v[String(h)] ?? null);
  const student = {
    'First Name': 'Nisha', 'Last Name': 'Kulkarni', 'Date of Birth': '14-02-2008', Gender: 'Female', Mobile: '9876501234', Division: 'A',
    'Admission Date': '2026-07-01', 'Enrolment No': 'DAC-IMP-001', 'Guardian Relation': 'Father', 'Guardian Name': 'Anil Kulkarni',
    'Consent Given By': 'Self', 'Consent Notice Version': 'N1',
  };
  await attach(page, wb, 'Students', [head, row(student)], 'new-admissions.xlsx');
  await expect(d.getByText('new-admissions.xlsx: 1 row, no problems.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(d.getByText('Imported 1 row from new-admissions.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  const students = page.getByRole('region', { name: 'Students' });
  await expect(students.getByRole('row', { name: /DAC-IMP-001/ })).toContainText('Division A');
  await students.getByRole('link', { name: 'DAC-IMP-001' }).click();
  await expect(page.getByRole('heading', { name: /Nisha Kulkarni/ })).toBeVisible();
});

test('the office imports new staff with their accounts from Excel', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Staff', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import staff from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const head = wb.sheets[0].rows[0];
  const row = (v: Record<string, Cell>) => head.map((h) => v[String(h)] ?? null);
  const base = { Category: 'Teaching', 'Employment Type': 'Permanent', Designation: 'Assistant Professor', Department: 'GEN', 'Joining Date': '01-07-2026', Role: 'faculty' };
  await attach(page, wb, 'Staff', [head, row({ ...base, 'Employee Code': 'GEN-IMP-1', 'Full Name': 'Kavita Shinde', Email: 'kavita.shinde@demo', Role: 'nobody' })], 'staff.xlsx');
  await expect(d.getByRole('region', { name: 'Problems' })).toContainText('Not an email address');
  await expect(d.getByRole('region', { name: 'Problems' })).toContainText('"nobody" is not a role you can give here');
  await d.getByRole('button', { name: 'Upload another file' }).click();
  await attach(page, wb, 'Staff', [head, row({ ...base, 'Employee Code': 'GEN-IMP-1', 'Full Name': 'Kavita Shinde', Email: 'kavita.shinde@demo.test', 'Qualification Level': 'Postgraduate', Qualification: 'MCom', 'Awarded By': 'Demo State University', 'Qualification Year': 2018 })], 'staff.xlsx');
  await expect(d.getByText('staff.xlsx: 1 row, no problems.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(d.getByText('Imported 1 row from staff.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('link', { name: 'Kavita Shinde' }).click();
  await expect(page.getByRole('heading', { name: 'Kavita Shinde' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Qualifications' }).getByRole('listitem', { name: 'MCom' })).toBeVisible();
});

test('the office back-enters attendance for a new student from Excel', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Batches', exact: true }).click();
  await page.getByRole('row', { name: /BCOM-2026/ }).getByRole('link', { name: 'Divisions' }).click();
  await expect(page.getByRole('heading', { name: BATCH })).toBeVisible();
  await page.getByRole('button', { name: 'Import attendance' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import attendance from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const lectures = wb.sheets.find((x) => x.name === 'Lectures')!.rows;
  const lecture = lectures.find((r) => String(r[5]).startsWith('Marked; window open'))!;
  expect(lecture[0]).toBe('DAC-LEC-00001');
  const head = wb.sheets[0].rows[0];
  await attach(page, wb, 'Attendance', [head, ['DAC-LEC-00001', 'DAC-IMP-001', 'P', null, null]], 'yesterday.xlsx');
  await expect(d.getByText('yesterday.xlsx: 1 row, no problems.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(d.getByText('Imported 1 row from yesterday.xlsx.')).toBeVisible();
});

test('the examination office loads a past semester’s results from Excel and publishes them', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Results', exact: true }).click();
  await expect(page).toHaveURL(/\/results(\?|$)/);
  await expect(async () => {
    await page.getByLabel('Batch').selectOption({ label: BATCH }, { timeout: 2000 });
    await expect(page).toHaveURL(/batchId=.+/, { timeout: 2000 });
  }).toPass();
  await page.getByRole('button', { name: 'Import past results' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import past results from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const periods = wb.sheets.find((x) => x.name === 'Periods')!.rows;
  expect(periods[2]).toEqual([2, 'Semester 2', 'No results yet: a new imported draft']);
  const head = wb.sheets[0].rows[0];
  const row = (x: Record<string, Cell>) => head.map((h) => x[String(h)] ?? null);
  await attach(
    page,
    wb,
    'Results',
    [
      head,
      row({
        'Enrolment No': 'DAC-IMP-001', 'Period No': 2, 'Academic Year': '2026-27', 'Subject Code': 'OLD201', 'Subject Name': 'Cost Accounting', Credits: 4,
        'Marks Obtained': 81, 'Marks Max': 100, Grade: 'A+', 'Grade Points': 9, Passed: 'Yes', 'Period Result': 'Pass', SGPA: 9, CGPA: 9,
      }),
    ],
    'old-sem2.xlsx',
  );
  await expect(d.getByText('old-sem2.xlsx: 1 row, no problems, 1 warning.')).toBeVisible();
  await expect(d.getByText('OLD201 is not in period 2 of this programme’s curriculum; kept as written')).toBeVisible();
  await d.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(d.getByText('Imported 1 row from old-sem2.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();

  const run = page.getByRole('row', { name: /Period 2/ });
  await expect(run).toContainText('Imported');
  await run.getByRole('link', { name: 'Period 2' }).click();
  await expect(page.getByRole('heading', { name: 'BCOM-2026 · Period 2 results' })).toBeVisible();
  await expect(page.getByText('Loaded from an earlier system as it was declared')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recompute' })).toHaveCount(0);
  await page.getByRole('button', { name: /Subjects/ }).click();
  await expect(page.getByRole('table', { name: /Subjects for/ })).toContainText('A+ (9)');
  await page.getByRole('button', { name: 'Publish' }).click();
  const p = page.getByRole('dialog');
  await p.getByLabel('Reason (saved in the audit log)').fill('Semester 2 results from the old system');
  await p.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revise' })).toHaveCount(0);
});

test('the office loads a new curriculum version from Excel', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Programmes', exact: true }).click();
  await page.getByRole('link', { name: 'Versions' }).first().click();
  await page.getByRole('button', { name: 'New version' }).click();
  const v = page.getByRole('dialog');
  await v.getByLabel('Version label').fill('2028');
  await v.getByLabel('Regulation').selectOption({ label: 'CBCS regulations 2026 · version 1' });
  await v.getByLabel('First batch').fill('2028');
  await v.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'BCOM · version 2028' })).toBeVisible();

  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import subjects and curriculum from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const head = wb.sheets[0].rows[0];
  const row = (x: Record<string, Cell>) => head.map((h) => x[String(h)] ?? null);
  await attach(
    page,
    wb,
    'Curriculum',
    [
      head,
      row({ 'Period No': 1, 'Subject Code': 'COM101' }),
      row({
        'Period No': 1, 'Subject Code': 'ECO110', 'Subject Name': 'Business Economics', 'Subject Type': 'Theory', Credits: 4, 'Lecture Hours': 4,
        Units: 'Demand and supply (12) | Market structures (10)', 'Course Outcomes': 'CO1: Explains how prices are set [Understand]',
      }),
    ],
    'bcom-2028.xlsx',
  );
  await expect(d.getByText('bcom-2028.xlsx: 2 rows, no problems.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(d.getByText('Imported 2 rows from bcom-2028.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  const sem1 = page.getByRole('region', { name: 'Semester 1' });
  await expect(sem1.getByRole('cell', { name: 'ECO110', exact: true })).toBeVisible();
  await expect(sem1).toContainText('8 core credits');
});

test('the office imports a feedback form from Excel and publishes it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Feedback forms', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import feedback questions from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  const head = wb.sheets[0].rows[0];
  const row = (x: Record<string, Cell>) => head.map((h) => x[String(h)] ?? null);
  const base = { 'Form Code': 'EXIT', 'Form Name': 'Course exit survey', 'Form Kind': 'Course', Mandatory: 'Yes' };
  await attach(
    page,
    wb,
    'Questions',
    [
      head,
      row({ ...base, 'Question Code': 'E1', 'Question Text': 'The course met its stated outcomes', 'Question Type': 'RATING' }),
      row({ ...base, 'Question Code': 'E2', 'Question Text': 'Which parts helped you most?', 'Question Type': 'MULTI', Options: 'Lectures | Practicals | Projects' }),
      row({ ...base, 'Question Code': 'E3', 'Question Text': 'Suggestions', 'Question Type': 'TEXT', Mandatory: 'No' }),
    ],
    'exit-survey.xlsx',
  );
  await expect(d.getByText('exit-survey.xlsx: 3 rows, no problems.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 3 rows' }).click();
  await expect(d.getByText('Imported 3 rows from exit-survey.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('link', { name: 'Course exit survey' }).click();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Version 1 is published.')).toBeVisible();
});

test('the accounts office imports a hostel fee structure from Excel', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Fee structures', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import fee structures from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  expect(wb.sheets.find((x) => x.name === 'Fee heads')!.rows.map((r) => r[0])).toContain('TUI');
  const head = wb.sheets[0].rows[0];
  const row = (x: Record<string, Cell>) => head.map((h) => x[String(h)] ?? null);
  await attach(
    page,
    wb,
    'Fee structures',
    [
      head,
      row({ 'Structure Code': 'BCOM-HOSTEL', 'Structure Name': 'BCom hostel 2026-27', Batch: 'BCOM-2026', 'Academic Year': '2026-27', 'Due Date': '2027-06-30', 'Fee Head Code': 'HOSTEL', 'Fee Head Name': 'Hostel fee', Amount: 24000 }),
      row({ 'Structure Code': 'BCOM-HOSTEL', 'Fee Head Code': 'TUI', Amount: 0 }),
    ],
    'hostel.xlsx',
  );
  await expect(d.getByText('hostel.xlsx: 2 rows, no problems, 1 warning.')).toBeVisible();
  await expect(d.getByText('HOSTEL (Hostel fee) is a new fee head and will be created')).toBeVisible();
  await d.getByRole('button', { name: 'Import 2 rows' }).click();
  await expect(d.getByText('Imported 2 rows from hostel.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('link', { name: /BCom hostel 2026-27/ }).click();
  await expect(page.getByRole('heading', { name: 'BCom hostel 2026-27' })).toBeVisible();
  await expect(page.getByLabel('Line 1 fee head').locator('option:checked')).toHaveText('Hostel fee');
  await expect(page.getByLabel('Line 1 amount')).toHaveValue('24000');
  await expect(page.getByRole('region', { name: 'Fee lines' })).toContainText('₹24,000.00');
});

test('the office adds a graduate from before the system as an alumnus from Excel', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Convert graduates' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByLabel('Batch').selectOption({ label: 'BCOM-2026' });
  await page.getByRole('button', { name: 'Import alumni' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import alumni from Excel' })).toBeVisible();
  const wb = await downloadTemplate(page);
  expect(wb.sheets.map((x) => x.name)).toContain('Enrolments');
  const head = wb.sheets[0].rows[0];
  const row = (x: Record<string, Cell>) => head.map((h) => x[String(h)] ?? null);
  await attach(
    page,
    wb,
    'Alumni',
    [
      head,
      row({
        'Enrolment No': 'DAC-OLD-001', 'Graduation Year': new Date().getFullYear(), 'First Name': 'Meera', 'Last Name': 'Joshi', 'Date of Birth': '1998-08-15',
        Gender: 'Female', 'Admission Date': '2026-06-15', 'Consent Notice Version': 'privacy-2019', City: 'Nashik', Occupation: 'Self-employed', Organisation: 'Joshi Traders',
      }),
    ],
    'old-alumni.xlsx',
  );
  await expect(d.getByText('old-alumni.xlsx: 1 row, no problems, 1 warning.')).toBeVisible();
  await d.getByRole('button', { name: 'Import 1 row' }).click();
  await expect(d.getByText('Imported 1 row from old-alumni.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();

  await nav(page).getByRole('link', { name: 'Alumni', exact: true }).click();
  const alum = page.getByRole('row', { name: /Meera Joshi/ });
  await expect(alum).toContainText('Joshi Traders');
  await expect(alum).toContainText('No contact');
});

test('the admin sees every import with its problems and files', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Excel imports', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Excel imports' })).toBeVisible();
  await expect(page.getByText('You see every import in your institutions.')).toBeVisible();
  const rows = page.getByRole('row').filter({ hasText: 'Faculty One' });
  await expect(rows).toHaveCount(4);
  await expect(page.getByRole('row', { name: /ese-marks-correction\.csv/ })).toContainText('Imported');
  const first = page.getByRole('row', { name: /ese-marks\.xlsx/ });
  await expect(first).toContainText('1 with errors');
  // The teacher chose "Upload another file", which discarded it.
  await expect(first).toContainText('Discarded');
  await first.getByRole('button', { name: 'Details of ese-marks.xlsx' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('region', { name: 'Problems' })).toContainText('Must be from 0 to 100');
  await expect(d.getByRole('link', { name: 'Error report' })).toBeVisible();
  // Only the person who uploaded a file can confirm or discard it.
  await expect(d.getByRole('button', { name: 'Discard' })).toHaveCount(0);
  const download = page.waitForEvent('download');
  await d.getByRole('link', { name: 'Error report' }).click();
  const report = readXlsx(readFileSync(await (await download).path()));
  expect(report.sheets[0].rows[0].at(-1)).toBe('Errors');
  expect(report.sheets[0].rows.map((r) => r.at(-1))).toContain('Total Marks: Must be from 0 to 100');
  await d.getByRole('button', { name: 'Close' }).click();

  await page.getByLabel('Status').selectOption('imported');
  await expect(page.getByRole('row').filter({ hasText: 'Faculty One' })).toHaveCount(3);
  await expect(page.getByRole('row', { name: /unit-1-questions\.xlsx/ })).toContainText('2 imported');
});
