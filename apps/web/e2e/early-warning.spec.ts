import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the accreditation stories. Asha Patil was detained earlier; the office lets her
// continue, she is invoiced for the year, and (time passing is simulated by moving her invoice's
// due date three weeks back) her fees fall overdue. The office's own rule flags her; her mentor,
// Faculty One, is told, calls her parent and closes the flag.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

test('the office sets a rule, assigns a mentor and the check flags Asha', async ({ page }) => {
  await asAdmin(page);
  // Asha continues her studies.
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Asha');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Asha Patil/ }).getByRole('link').click();
  const card = page.getByRole('article', { name: 'BCOM enrolment' });
  await card.getByRole('button', { name: 'Change status' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('New status').selectOption({ label: 'Active' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(card.getByText('Active', { exact: true })).toBeVisible();

  // She is invoiced for the year.
  await nav(page).getByRole('link', { name: 'Fee structures' }).click();
  await page.getByRole('link', { name: 'BCom first year 2026-27' }).click();
  await page.getByRole('button', { name: 'Raise invoices' }).click();
  await expect(page.getByRole('status')).toContainText('Raised 1 invoice.');
  // Three weeks later, the invoice is past its due date.
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query(`update fin.invoices i set due_date = current_date - 21 from stu.enrolments e join stu.students s on s.id = e.student_id
                   where e.id = i.enrolment_id and s.first_name = 'Asha' and i.status = 'issued'`);
  await db.end();

  await nav(page).getByRole('link', { name: 'Early-warning rules' }).click();
  await expect(page.getByRole('heading', { name: 'Early-warning rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New rule' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Fees overdue a week');
  await d.getByLabel('Flag students when').selectOption({ label: 'Fees overdue' });
  await d.getByLabel('Days after the due date').fill('7');
  await d.getByLabel('At least this much owed (₹)').fill('1000');
  await d.getByLabel('Severity').selectOption({ label: 'High' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('listitem', { name: 'Fees overdue a week' })).toContainText('At least ₹1000 owed 7 days after the due date');

  // A combined rule: only when attendance is low and fees are overdue together. Switched off, so the story below is unchanged.
  await page.getByRole('button', { name: 'New rule' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Absent and owing');
  await d.getByLabel('Flag students when').selectOption({ label: 'All of two to four conditions hold' });
  await d.getByLabel(/^Condition 1( \*)?$/).selectOption({ label: 'Attendance below' });
  await d.getByLabel('Condition 1: Attendance below (%)').fill('50');
  await d.getByLabel('Condition 1: Over the last (days)').fill('30');
  await d.getByLabel('Condition 1: Only after this many lectures').fill('5');
  await d.getByLabel(/^Condition 2( \*)?$/).selectOption({ label: 'Fees overdue' });
  await d.getByLabel('Condition 2: Days after the due date').fill('15');
  await d.getByLabel('Condition 2: At least this much owed (₹)').fill('2000');
  await d.getByLabel('Severity').selectOption({ label: 'High' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const combined = page.getByRole('listitem', { name: 'Absent and owing' });
  await expect(combined).toContainText('Attendance under 50% over 30 days (after 5 lectures), and At least ₹2000 owed 15 days after the due date');
  await combined.getByRole('button', { name: 'Switch off' }).click();
  await expect(combined).toContainText('Off');

  await nav(page).getByRole('link', { name: 'Mentors' }).click();
  await expect(page.getByRole('heading', { name: 'Mentors' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Batch').selectOption({ label: 'BCOM-2026 · BCom first year 2026' });
  await page.getByRole('checkbox', { name: 'Select Asha Patil' }).check();
  await page.getByLabel('Mentor').selectOption({ label: 'Faculty One' });
  await page.getByRole('button', { name: 'Assign to 1 selected' }).click();
  await expect(page.getByRole('status')).toContainText('Mentor assigned to 1 student.');
  await expect(page.getByRole('row', { name: 'Asha Patil' })).toContainText('Faculty One');

  await nav(page).getByRole('link', { name: 'Early warning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Early warning' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByRole('status')).toContainText('Checked: 1 new flag, 1 live.');
  const row = page.getByRole('row', { name: 'Asha Patil Fees overdue a week' });
  await expect(row).toContainText('High');
  await expect(row).toContainText('Faculty One');
  await expect(row).toContainText('overdue on 1 invoice');

  // The home dashboard counts her.
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Students flagged' })).toContainText('1');
});

test('her mentor is told, records a call to her parent and closes the flag', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  const mine = page.getByRole('link', { name: 'My mentees flagged' });
  await expect(mine).toContainText('1');
  await expect(mine).toContainText('of 1 mentees');
  await mine.click();
  await expect(page.getByRole('heading', { name: 'Early warning' })).toBeVisible();
  await page.getByRole('row', { name: 'Asha Patil Fees overdue a week' }).getByRole('link', { name: 'Asha Patil' }).click();
  await expect(page.getByRole('heading', { name: 'Asha Patil' })).toBeVisible();

  const form = page.getByRole('form', { name: 'Record an intervention' });
  await form.getByLabel('What').selectOption({ label: 'Contacted parent' });
  await form.getByLabel('Notes').fill('Spoke to her father; the fees will be paid by the end of the month.');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Contacted parent ·')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Flag' })).toContainText('In progress');

  await page.getByRole('button', { name: 'Close flag' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Outcome').fill('Family agreed a payment date with the accounts office.');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('region', { name: 'Flag' })).toContainText('Closed');
  await expect(page.getByRole('region', { name: 'Flag' })).toContainText('Family agreed a payment date');
  await expect(page.getByRole('form', { name: 'Record an intervention' })).toHaveCount(0);

  // The trends show the week's flag raised and closed, with none left live.
  await nav(page).getByRole('link', { name: 'Early warning', exact: true }).click();
  await page.getByRole('link', { name: 'Trends' }).click();
  await expect(page.getByRole('heading', { name: 'Early-warning trends' })).toBeVisible();
  await expect(page.getByRole('figure', { name: 'Live flags at the end of each week' })).toBeVisible();
  const thisWeek = page.getByRole('table', { name: 'Flags by week' }).getByRole('row').nth(1);
  await expect(thisWeek.getByRole('cell')).toHaveText([/.+/, '0', '0 · 0 · 0', '1', '1', '0']);
  await expect(page.getByRole('row', { name: 'Fees overdue a week' }).getByRole('cell')).toHaveText(['Fees overdue a week', '1', '0']);
  await page.getByLabel('Period').selectOption({ label: 'Last 26 weeks' });
  await expect(page.getByRole('table', { name: 'Flags by week' }).getByRole('row')).toHaveCount(27);
});
