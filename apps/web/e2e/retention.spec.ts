import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the contact corrections. The admin has an in-app notification from three years ago (written to the database).
// The office previews a two-year rule for notifications, turns it on and runs it.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';

test('the office previews, turns on and runs a retention rule for old notifications', async ({ page }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query(`insert into ntf.notifications (user_id, group_id, institution_id, kind, title, created_at)
                  select u.id, i.group_id, i.id, 'test.old', 'Timetable for 2023', now() - interval '3 years'
                    from iam.users u, org.institutions i where u.email = 'admin@demo.test' and i.code = 'DAC'`);
  await db.end();

  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Data retention' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const card = page.getByRole('form', { name: 'Old notifications' });
  await expect(card).toContainText('Off');
  await expect(card.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await card.getByLabel('Keep for (months)').fill('24');
  await card.getByRole('button', { name: 'Preview' }).click();
  await expect(card.getByRole('status', { name: 'Preview' })).toContainText('1 notifications from before');
  await expect(card.getByRole('status', { name: 'Preview' })).toContainText('test.old');
  await card.getByLabel('Delete automatically every day').check();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card).toContainText('Saved. It runs every day from now on.');
  await expect(card).toContainText('On: keeps 24 months');
  await card.getByRole('button', { name: 'Run now' }).click();
  await expect(card).toContainText('cannot be undone');
  await card.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(card).toContainText('Removed 1 notifications.');
  const run = page.getByRole('table', { name: 'Runs' }).getByRole('row', { name: /Old notifications/ });
  await expect(run).toContainText('1');
  await expect(run).not.toContainText('Daily schedule');
  await expect(page.getByRole('form', { name: 'Applications that did not lead to admission' })).toContainText('Off');
});
