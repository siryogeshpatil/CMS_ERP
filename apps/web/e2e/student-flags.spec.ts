import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the teaching plan copy story. Tanvi's admission fee falls overdue (simulated by moving
// its due date back). The office lets the "Fees overdue a week" rule show its flags to students with
// a message; the next check flags Tanvi, who sees the note on her phone.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const MESSAGE = 'You have fees overdue. Please see the accounts office or pay online this week.';

test('the office shows a rule’s flags to students and runs the check', async ({ page }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query(`update fin.invoices set due_date = current_date - 10 where title = 'Admission fee: BCom lateral admissions 2026' and status = 'issued'`);
  await db.end();

  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Early-warning rules' }).click();
  await expect(page.getByRole('heading', { name: 'Early-warning rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const rule = page.getByRole('listitem', { name: 'Fees overdue a week' });
  await expect(rule).toContainText('Flags are seen by staff only');
  await rule.getByRole('button', { name: 'Edit' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Message to the student').fill(MESSAGE);
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(rule).toContainText(`Students see their flag: “${MESSAGE}”`);

  await nav(page).getByRole('link', { name: 'Early warning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Early warning' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByRole('status')).toContainText('Checked:');
  await expect(page.getByRole('row', { name: 'Tanvi Joshi Fees overdue a week' })).toBeVisible();
});

test('Tanvi sees the note on her phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill('tanvi.joshi@student.test');
  await page.getByLabel('Password').fill('Tanvi-studies-2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  const notes = page.getByRole('region', { name: 'Notes from your college' });
  await expect(notes).toContainText(MESSAGE);
  await expect(notes).toContainText('overdue');
  await expect(notes).not.toContainText('High');
});
