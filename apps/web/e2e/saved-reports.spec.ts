import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. The office saves the student register of the arts college to arrive every Monday,
// covering the week just ended, then asks for it straight away.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());

async function lastMail(subject: string) {
  for (let i = 0; i < 20; i++) {
    const files = (await readdir(OUTBOX).catch(() => [] as string[])).filter((f) => f.endsWith('.txt')).sort().reverse();
    for (const f of files) {
      const text = await readFile(path.join(OUTBOX, f), 'utf8');
      if (text.includes(`Subject: ${subject}`)) return { text, attachments: (await readdir(OUTBOX)).filter((x) => x.startsWith(`${f}.`)) };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No email with the subject ${subject}`);
}

test('the office schedules the student register for every Monday and gets it now', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Reports' }).click();
  await page.getByRole('navigation', { name: 'Report list' }).getByRole('button', { name: 'Student register' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Save or schedule' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Name *', { exact: true }).fill('Weekly admissions');
  await d.getByLabel('Dates').selectOption({ label: 'The last 7 days, up to yesterday' });
  await d.getByLabel('File').selectOption({ label: 'Excel' });
  await d.getByLabel('Email it to me').selectOption({ label: 'Every week' });
  await d.getByLabel('Day of the week').selectOption({ label: 'Monday' });
  await d.getByLabel('At *', { exact: true }).selectOption({ label: '08:00' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();

  const saved = page.getByRole('region', { name: 'My saved reports' }).getByRole('listitem', { name: 'Weekly admissions' });
  await expect(saved).toContainText('Student register');
  await expect(saved).toContainText('The last 7 days, up to yesterday · Excel · Every Monday at 08:00 · next');
  await expect(saved).toContainText('Scheduled');

  await saved.getByRole('button', { name: 'Email me now' }).click();
  await expect(page.getByText('Weekly admissions is on its way to your email.')).toBeVisible();
  await expect(saved).toContainText(/Last sent .*: \d+ rows/);
  const mail = await lastMail('Weekly admissions: Student register');
  expect(mail.text).toContain(`To: ${E2E.admin.email}`);
  expect(mail.text).toContain('Institution: Demo Arts and Commerce College');
  expect(mail.attachments.some((a) => /students-\d{4}-\d{2}-\d{2}\.xlsx$/.test(a))).toBe(true);

  // Opening it puts its filters back on the form.
  await page.goto('/reports');
  await page.getByRole('region', { name: 'My saved reports' }).getByRole('listitem', { name: 'Weekly admissions' }).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { name: 'Student register' })).toBeVisible();
  await expect(page.getByLabel('Institution')).toHaveValue(/.+/);
});
