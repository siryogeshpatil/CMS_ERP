import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the admissions stories: BCOM 2026 has batch BCOM-2026 with Rohan Deshmukh admitted
// (Asha Patil is detained, so she is not on the class list). Faculty One teaches at the college.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
const COLLEGE = 'Demo Arts and Commerce College';
const YESTERDAY = day(-1);

async function pickOption(select: ReturnType<Page['getByLabel']>, text: string) {
  await expect(select.locator('option', { hasText: text })).toHaveCount(1);
  await select.selectOption((await select.locator('option', { hasText: text }).getAttribute('value'))!);
}

async function chooseClass(page: Page) {
  await pickOption(page.getByLabel('Term'), 'Teaching term');
  await page.getByLabel('Batch').selectOption({ label: 'BCOM-2026 · BCom first year 2026' });
}

test('the admin sets up statuses, the marking window, a room and the weekly timetable', async ({ page }) => {
  await asAdmin(page);

  // A term around today, inside the 2026-27 academic year.
  await nav(page).getByRole('link', { name: 'Academic calendar', exact: true }).click();
  await page.getByRole('row', { name: /2026-27/ }).getByRole('link', { name: 'Calendar' }).click();
  await page.getByRole('button', { name: 'Add term' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Teaching term');
  await d.getByLabel('Start date').fill(day(-7));
  await d.getByLabel('End date').fill(day(30));
  await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
  await d.getByLabel('Period').selectOption('1');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();

  await nav(page).getByRole('link', { name: 'Attendance statuses', exact: true }).click();
  for (const [code, label, kind] of [['P', 'Present', 'Present (counts as attended)'], ['A', 'Absent', 'Absent']] as const) {
    await page.getByRole('button', { name: 'New status' }).click();
    d = page.getByRole('dialog');
    await d.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
    await d.getByRole('textbox', { name: 'Code *', exact: true }).fill(code);
    await d.getByRole('textbox', { name: 'Label *', exact: true }).fill(label);
    await d.getByLabel('Kind').selectOption({ label: kind });
    await d.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('cell', { name: code, exact: true })).toBeVisible();
  }

  await nav(page).getByRole('link', { name: 'Attendance settings', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByLabel(/Marking window/)).toBeEnabled();
  await page.getByLabel(/Marking window/).fill('48');
  await page.getByLabel(/Alert margin/).fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await nav(page).getByRole('link', { name: 'Rooms', exact: true }).click();
  await page.getByRole('button', { name: 'New room' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByRole('textbox', { name: 'Code *', exact: true }).fill('101');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Room 101');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('cell', { name: 'Room 101', exact: true })).toBeVisible();

  await nav(page).getByRole('link', { name: 'Timetable', exact: true }).click();
  await chooseClass(page);
  await page.getByRole('button', { name: 'Assign a teacher' }).click();
  d = page.getByRole('dialog');
  await pickOption(d.getByLabel('Subject'), 'COM101');
  await d.getByLabel('Teacher').selectOption({ label: 'Faculty One' });
  await d.getByRole('button', { name: 'Assign' }).click();
  await expect(d).toBeHidden();
  const assignments = page.getByRole('region', { name: 'Teaching assignments' });
  await expect(assignments.getByRole('row', { name: /COM101/ })).toContainText('Faculty One');

  const addSlot = async (start: string, end: string) => {
    await assignments.getByRole('row', { name: /COM101/ }).getByRole('button', { name: 'Add slot' }).click();
    const s = page.getByRole('dialog');
    await s.getByLabel('Day').selectOption({ label: weekdayOf(YESTERDAY) });
    await s.getByLabel('Starts').fill(start);
    await s.getByLabel('Ends').fill(end);
    await s.getByLabel('Room').selectOption({ label: '101 · Room 101' });
    await s.getByRole('button', { name: 'Add slot' }).click();
    return s;
  };
  await expect(await addSlot('20:00', '21:00')).toBeHidden();
  const grid = page.getByRole('group', { name: weekdayOf(YESTERDAY) });
  await expect(grid).toContainText('20:00–21:00 COM101');
  // The same teacher cannot be in two places at once; the reason is shown.
  const clash = await addSlot('20:30', '21:30');
  await expect(clash.getByText(/clash with the COM101 slot/i)).toBeVisible();
  await clash.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Generate lectures' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('From').fill(YESTERDAY);
  await d.getByLabel('To').fill(YESTERDAY);
  await d.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByText('1 lectures created, 0 skipped for holidays, 0 already there.')).toBeVisible();
});

test('the teacher takes attendance for their lecture and completes it with the topic', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Lectures', exact: true }).click();
  const row = page.getByRole('row', { name: /COM101 Lecture/ });
  await expect(row).toContainText('Faculty One');
  await row.getByRole('link', { name: 'COM101 Lecture' }).click();

  const reg = page.getByRole('region', { name: 'Attendance register' });
  await expect(reg).toContainText('Marking is open until');
  await expect(reg).toContainText('Rohan Deshmukh');
  await expect(reg.getByText('Asha Patil')).toHaveCount(0); // detained, so not on the class list
  await reg.getByLabel('Topic covered').fill('Journal entries');
  await reg.getByRole('button', { name: 'Mark everyone present' }).click();
  await expect(reg.getByLabel('Mark for Rohan Deshmukh')).toHaveValue(/.+/);
  await reg.getByRole('button', { name: 'Save attendance and complete lecture' }).click();
  await expect(page.getByText('Attendance saved.')).toBeVisible();
  await expect(page.getByText('Topic covered: Journal entries')).toBeVisible();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
});

test('the admin sees the percentages and standing by the regulation', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Attendance', exact: true }).click();
  await chooseClass(page);
  const summary = page.getByRole('region', { name: 'Attendance summary' });
  await expect(summary).toContainText('Minimum 75%');
  const rohan = summary.getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(rohan).toContainText('100%');
  await expect(rohan).toContainText('Eligible');
  await page.getByLabel('Defaulters only').check();
  await expect(summary).toContainText('No defaulters.');
});
