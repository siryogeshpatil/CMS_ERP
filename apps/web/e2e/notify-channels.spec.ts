import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the reports stories. The college decides that announcements also go out by email.
// The next staff announcement reaches Faculty One by email; Faculty One then turns those emails
// off, and the log shows why the following one was not emailed.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

// Faculty One's row for announcement news; the log also lists the invite sent when the account was made.
const newsRow = (log: Locator) => log.getByRole('row', { name: /Faculty One/ }).filter({ hasNotText: 'Account invite' });

test('the office writes an email template for announcements', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Message templates' }).click();
  await expect(page.getByRole('heading', { name: 'Message templates' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Write Email for Announcements' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Subject *' }).fill('{{institution}}: {{title}}');
  await d.getByRole('textbox', { name: 'Message *' }).fill('Dear {{student}},');
  await expect(d.getByRole('region', { name: 'Preview' })).toContainText('{{student}} is not a placeholder');
  await d.getByRole('textbox', { name: 'Message *' }).fill('Dear {{name}},\n\n{{body}}\n\nThe college office');
  await expect(d.getByRole('region', { name: 'Preview' })).toContainText('Dear Asha Patil,');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('row', { name: /^Announcements/ })).toContainText('Sending');
});

async function announce(page: Page, title: string) {
  await nav(page).getByRole('link', { name: 'Announcements', exact: true }).click();
  await page.getByRole('button', { name: 'New announcement' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('To').selectOption('staff');
  await d.getByLabel('Title').fill(title);
  await d.getByLabel('Message').fill('Stock-taking all day. Returns can be dropped at the office.');
  await d.getByRole('button', { name: 'Save draft' }).click();
  const item = page.getByRole('listitem', { name: title });
  await item.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(item).toContainText('Published');
}

async function openLog(page: Page) {
  await nav(page).getByRole('link', { name: 'Message log' }).click();
  await expect(page.getByRole('heading', { name: 'Message log' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  return page.getByRole('table', { name: 'Deliveries' });
}

test('the next staff announcement is emailed to Faculty One', async ({ page }) => {
  await asAdmin(page);
  await announce(page, 'Library closed on Monday');
  const log = await openLog(page);
  await page.getByRole('button', { name: 'Send queued now' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Sent \d+/ })).toBeVisible();
  await page.getByLabel('Status').selectOption('sent');
  await expect(newsRow(log)).toContainText('Sent');
  await expect(newsRow(log)).toContainText('f***@demo.test');

  const mails = readdirSync(OUTBOX)
    .filter((f) => f.endsWith(`-email-${faculty.email}.txt`))
    .map((f) => readFileSync(path.join(OUTBOX, f), 'utf8'));
  const mail = mails.find((m) => m.includes(`Subject: ${COLLEGE}: Library closed on Monday`));
  expect(mail).toContain('Dear Faculty One,');
  expect(mail).toContain('Stock-taking all day.');
});

test('Faculty One turns announcement emails off, and the log shows why the next one was not sent', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await page.goto('/account');
  const box = page.getByRole('checkbox', { name: 'Email: Announcements', exact: true });
  await expect(box).toBeChecked();
  await box.click();
  await expect(box).not.toBeChecked();
  // Fee receipts cannot be refused.
  await expect(page.getByRole('checkbox', { name: 'Email: Fee payment received', exact: true })).toBeDisabled();

  await page.context().clearCookies();
  await asAdmin(page);
  await announce(page, 'Library open late on Friday');
  const log = await openLog(page);
  await page.getByLabel('Status').selectOption('skipped');
  await expect(newsRow(log)).toHaveCount(1);
  await expect(newsRow(log)).toContainText('turned off by the user');
});
