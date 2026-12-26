import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the staff documents story. Leave at the college goes through an approval workflow
// (which escalates on its own), so the office first decides leave directly again; Faculty One
// applies for a day of medical leave, which is made three days old here; the office turns on
// reminders after two days and sends the due ones now.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
// A Monday at least six weeks away, clear of the leave in earlier stories.
const day = (() => {
  let d = new Date(Date.now() + 42 * 86400000);
  while (d.getUTCDay() !== 1) d = new Date(d.getTime() + 86400000);
  return d.toISOString().slice(0, 10);
})();

test('the office decides leave directly again', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Leave types and rules' }).click();
  await expect(page.getByRole('heading', { name: 'Leave types and rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const rules = page.getByRole('form', { name: 'Leave year and weekly off' });
  await rules.getByLabel('Approval workflow for leave').selectOption('');
  await rules.getByRole('button', { name: 'Save' }).click();
  await expect(rules.getByRole('status')).toHaveText('Saved');
});

test('a teacher applies for a day of medical leave', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  await page.getByRole('button', { name: 'Apply for leave' }).click();
  const d = page.getByRole('dialog');
  // What is left depends on whether these dates fall in this leave year or the next.
  const type = d.getByLabel('Leave type');
  await type.selectOption((await type.locator('option', { hasText: 'Medical leave' }).getAttribute('value')) ?? '');
  await d.getByLabel('From').fill(day);
  await d.getByLabel('Reason').fill('Dental surgery');
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Applied for 1 day of Medical leave.')).toBeVisible();
});

test('the office reminds approvers of leave left waiting', async ({ page }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  try {
    const r = await db.query(
      `update hrm.leave_requests r set created_at = now() - interval '3 days'
         from hrm.leave_types t where t.id = r.leave_type_id and t.name = 'Medical leave' and r.status = 'pending' and r.from_date = $1`,
      [day],
    );
    expect(r.rowCount).toBe(1);
  } finally {
    await db.end();
  }

  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Message templates' }).click();
  await expect(page.getByRole('heading', { name: 'Message templates' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'Reminders for work left waiting' });
  await form.getByLabel('Send reminders').check();
  await form.getByLabel('Remind after (days)').fill('2');
  await form.getByLabel('Repeat every (days)').fill('7');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('status')).toHaveText('Saved');
  await expect(form).toContainText('Waiting more than 2 days now: 1 leave request');
  await form.getByRole('button', { name: 'Send due reminders now' }).click();
  await expect(form.getByRole('status')).toContainText(/Sent \d+ reminders?\./);
  await form.getByRole('button', { name: 'Send due reminders now' }).click();
  await expect(form.getByRole('status')).toContainText('Nothing to send');
});
