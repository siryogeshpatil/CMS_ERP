import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the fee claims. The college's privacy contact is set up (privacy story). Rohan Deshmukh's mother is on
// his record with an old mobile number (written to the database, as the student stories cover adding
// guardians). On his phone Rohan asks for the corrections; the office completes the request and the
// record changes.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';

test('Rohan asks for his and his mother’s phone numbers to be corrected on his phone', async ({ page }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query(`insert into stu.guardians (group_id, student_id, relation, name, mobile, is_primary)
                  select s.group_id, s.id, 'mother', 'Sushila Deshmukh', '9822011111', true from stu.students s
                   where s.first_name = 'Rohan' and s.last_name = 'Deshmukh'`);
  await db.end();

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill('rohan.deshmukh@student.test');
  await page.getByLabel('Password').fill('Rohan-studies-2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/privacy');
  const box = page.getByRole('region', { name: 'My contact details' });
  await expect(box).toContainText('Sushila Deshmukh');
  await expect(box).toContainText('9822011111');
  await box.getByRole('button', { name: 'Correct them' }).click();
  const form = page.getByRole('form', { name: 'Correct my contact details' });
  await form.getByRole('button', { name: 'Ask for these corrections' }).click();
  await expect(form.getByRole('alert')).toContainText('differs');
  await form.getByLabel('Your mobile').fill('98220 22222');
  await form.getByLabel('Mother (Sushila Deshmukh) mobile').fill('9822033333');
  await form.getByLabel('Anything the college should know').fill('My mother changed her number in December.');
  await form.getByRole('button', { name: 'Ask for these corrections' }).click();
  const pending = box.getByRole('status');
  await expect(pending).toContainText('Correction asked for');
  await expect(pending.getByRole('row', { name: /Mother \(Sushila Deshmukh\) mobile/ })).toContainText('9822033333');
  await expect(pending.getByRole('row', { name: /Your mobile/ })).toContainText('9822022222');
  await expect(box.getByRole('button', { name: 'Correct them' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'My requests' }).getByRole('listitem', { name: 'Correct my personal data' })).toContainText('Open');
});

test('the office completes the request and the record changes', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Privacy requests', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('table', { name: 'Privacy requests' }).getByRole('row', { name: /Rohan Deshmukh/ }).filter({ hasText: 'Correct my personal data' });
  await row.getByRole('link', { name: 'Correct my personal data' }).click();
  const changes = page.getByRole('region', { name: 'Changes asked for' });
  await expect(changes.getByRole('row', { name: /Mother \(Sushila Deshmukh\) mobile/ })).toContainText('9822011111');
  await expect(changes).toContainText('Completing the request writes these to the record');
  const form = page.getByRole('form', { name: 'Decide' });
  await form.getByLabel('Reply to the student').fill('Checked with your mother and updated both numbers.');
  await form.getByRole('button', { name: 'Save decision' }).click();
  await expect(changes).toContainText('Written to the record');
  await page.getByRole('link', { name: 'Open the student record' }).click();
  await expect(page.getByRole('region', { name: 'Guardians' })).toContainText('9822033333');
  await expect(page.getByText('9822022222').first()).toBeVisible();
});
