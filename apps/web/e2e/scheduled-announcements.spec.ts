import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the salary arrears story. The office writes a staff announcement and schedules it for
// two hours from now, moves it off the schedule and back, and in the end publishes it at once.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'Staff meeting on Friday';
// The time in two hours as a date-time field takes it, in this machine's (and the browser's) zone.
const later = (() => {
  const d = new Date(Date.now() + 2 * 3_600_000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
})();

test('the office schedules an announcement, then publishes it at once', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Announcements', exact: true }).click();
  await page.getByRole('button', { name: 'New announcement' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('To').selectOption('staff');
  await d.getByLabel('Title').fill(TITLE);
  await d.getByLabel('Message').fill('In the seminar hall at 4 pm.');
  await d.getByRole('button', { name: 'Save draft' }).click();
  const item = page.getByRole('listitem', { name: TITLE });
  await expect(item).toContainText('Draft');

  await item.getByRole('button', { name: 'Schedule' }).click();
  const s = page.getByRole('dialog', { name: 'Schedule the announcement' });
  await s.getByLabel('Goes out at').fill(later);
  await s.getByRole('button', { name: 'Schedule' }).click();
  await expect(s).toBeHidden();
  await expect(item).toContainText('Scheduled');
  await expect(item).toContainText('Goes out');
  await expect(item).toContainText('scheduled by');

  await item.getByRole('button', { name: 'Unschedule' }).click();
  await expect(item).toContainText('Draft');
  await expect(item).not.toContainText('Goes out');

  await item.getByRole('button', { name: 'Schedule' }).click();
  await s.getByLabel('Goes out at').fill(later);
  await s.getByRole('button', { name: 'Schedule' }).click();
  await expect(item).toContainText('Scheduled');
  await item.getByRole('button', { name: 'Publish now' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(item).toContainText('Published');
  await expect(item).toContainText(/sent to [1-9]/);
});
