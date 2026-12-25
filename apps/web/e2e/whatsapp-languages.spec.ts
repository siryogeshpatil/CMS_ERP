import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after payroll. The office writes announcements in Marathi as well as English, and adds the
// WhatsApp template it had approved. Faculty One chooses Marathi and turns WhatsApp on, so the
// next staff announcement reaches them by email in Marathi and on WhatsApp.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const MOBILE = '+919800077123';
const COLLEGE = 'Demo Arts and Commerce College';

test.beforeAll(async () => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query('update iam.users set mobile = $2 where email = $1', [faculty.email, MOBILE]);
  await db.end();
});

async function openTemplates(page: Page) {
  await nav(page).getByRole('link', { name: 'Message templates' }).click();
  await expect(page.getByRole('heading', { name: 'Message templates' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
}

test('the office writes a WhatsApp template and a Marathi email for announcements', async ({ page }) => {
  await asAdmin(page);
  await openTemplates(page);
  await expect(page.getByLabel('Language')).toHaveValue('en');
  await page.getByRole('button', { name: 'Write WhatsApp for Announcements' }).click();
  let d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { level: 2 })).toContainText('WhatsApp in English');
  await d.getByRole('textbox', { name: 'WhatsApp template name *' }).fill('Staff Notice');
  await d.getByRole('textbox', { name: 'Message *' }).fill('Hello {{name}}, {{institution}}: {{title}}');
  await expect(d.getByRole('region', { name: 'Preview' })).toContainText('{{1}} Asha Patil');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d.getByRole('alert')).toContainText('lower-case letters');
  await d.getByRole('textbox', { name: 'WhatsApp template name *' }).fill('staff_notice');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();

  await page.getByLabel('Language').selectOption('mr');
  const row = page.getByRole('row', { name: /^Announcements/ });
  await expect(row).toContainText('Also in: English');
  await page.getByRole('button', { name: 'Write Email for Announcements' }).click();
  d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { level: 2 })).toContainText('Email in मराठी (Marathi)');
  await d.getByRole('textbox', { name: 'Subject *' }).fill('{{institution}}: {{title}}');
  await d.getByRole('textbox', { name: 'Message *' }).fill('नमस्कार {{name}},\n\n{{body}}');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(row.getByRole('button', { name: 'Edit Email for Announcements' })).toBeVisible();
});

test('Faculty One chooses Marathi and turns WhatsApp on for announcements', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await page.goto('/account');
  await page.getByLabel('Language for messages').selectOption('mr');
  await expect(page.getByLabel('Language for messages')).toHaveValue('mr');
  const wa = page.getByRole('checkbox', { name: 'WhatsApp: Announcements', exact: true });
  await expect(wa).not.toBeChecked();
  await wa.click();
  await expect(wa).toBeChecked();
  // Emails for announcements were turned off in an earlier story; turn them back on.
  const email = page.getByRole('checkbox', { name: 'Email: Announcements', exact: true });
  if (!(await email.isChecked())) await email.click();
  await expect(email).toBeChecked();
  // WhatsApp can be refused even for messages that always go by email.
  await expect(page.getByRole('checkbox', { name: 'WhatsApp: Fee payment received', exact: true })).toBeEnabled();
});

test('the next announcement reaches Faculty One in Marathi by email and on WhatsApp', async ({ page }) => {
  await asAdmin(page);
  const title = 'Staff meeting on Saturday';
  await nav(page).getByRole('link', { name: 'Announcements', exact: true }).click();
  await page.getByRole('button', { name: 'New announcement' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('To').selectOption('staff');
  await d.getByLabel('Title').fill(title);
  await d.getByLabel('Message').fill('In the seminar hall at 11:00.');
  await d.getByRole('button', { name: 'Save draft' }).click();
  const item = page.getByRole('listitem', { name: title });
  await item.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(item).toContainText('Published');

  await nav(page).getByRole('link', { name: 'Message log' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Send queued now' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Sent \d+/ })).toBeVisible();
  await page.getByLabel('Channel').selectOption('whatsapp');
  const log = page.getByRole('table', { name: 'Deliveries' });
  await expect(log.getByRole('row', { name: /Faculty One/ }).first()).toContainText('Sent');
  await expect(log.getByRole('row', { name: /Faculty One/ }).first()).toContainText('English');

  const files = readdirSync(OUTBOX);
  const wa = files.filter((f) => f.endsWith(`-whatsapp-${MOBILE}.txt`)).map((f) => readFileSync(path.join(OUTBOX, f), 'utf8'));
  const msg = wa.find((m) => m.includes(title));
  expect(msg).toContain('Template: staff_notice (en)');
  expect(msg).toContain(`Parameters: ["Faculty One","${COLLEGE}","${title}"]`);
  const mails = files.filter((f) => f.endsWith(`-email-${faculty.email}.txt`)).map((f) => readFileSync(path.join(OUTBOX, f), 'utf8'));
  const mail = mails.find((m) => m.includes(`Subject: ${COLLEGE}: ${title}`));
  expect(mail).toContain('नमस्कार Faculty One,');
});
