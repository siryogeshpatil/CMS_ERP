import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the document expiry stories. The college asks for a reminder 30 days before a domicile certificate expires.
// Tanvi's, verified in the expiry stories, is moved to run out in ten days; the office sends the
// due reminders and Tanvi sees the reminder and the "Expires soon" mark on her phone.
test.describe.configure({ mode: 'serial' });

const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const LABEL = 'Domicile certificate';

test('the office sends a reminder before Tanvi’s certificate expires', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Document types' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  const type = page.getByRole('list', { name: 'Document types' }).getByRole('listitem', { name: LABEL });
  await expect(page.getByRole('region', { name: 'Expiry reminders' })).toHaveCount(0);
  await type.getByRole('button', { name: 'Edit' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Remind the student this many days before it expires').fill('30');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(type).toContainText('expires, reminder 30 days before');

  // Ten days left on the certificate (the date cannot be changed in the app once verified).
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query('begin');
  await db.query('alter table stu.student_documents disable trigger check_row');
  await db.query(
    `update stu.student_documents d set valid_until = (now() at time zone 'Asia/Kolkata')::date + 10
       from stu.document_types t, stu.students s, iam.users u
      where t.id = d.type_id and t.code = 'domicile' and s.id = d.student_id and u.id = s.user_id and u.email = $1 and d.status = 'accepted'`,
    [tanvi.email],
  );
  await db.query('alter table stu.student_documents enable trigger check_row');
  await db.query('commit');
  await db.end();

  const box = page.getByRole('region', { name: 'Expiry reminders' });
  await box.getByRole('button', { name: 'Send due reminders now' }).click();
  await expect(box.getByRole('status')).toHaveText('1 student reminded.');
  await box.getByRole('button', { name: 'Send due reminders now' }).click();
  await expect(box.getByRole('status')).toHaveText('0 students reminded.');

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(tanvi.email);
  await phone.getByLabel('Password').fill(tanvi.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto('/portal/notifications');
  const notice = phone.getByRole('listitem', { name: `Expires soon: ${LABEL}` });
  await expect(notice).toContainText('Upload a current one in Documents on the portal.');
  await phone.goto('/portal/documents');
  await expect(phone.getByRole('region', { name: 'Documents' }).getByRole('listitem', { name: LABEL })).toContainText('Expires soon');
});
