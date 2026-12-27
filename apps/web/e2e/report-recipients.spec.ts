import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after account-email-log. The office has the weekly attendance report sent to the vice principal as well. A
// faculty member, who may not run it, is refused. The vice principal then stops receiving it.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const vp = { email: 'vp.meera@demo.test', password: 'Approve-Carefully-2026!' };
const faculty = 'faculty.one@demo.test';

test('a scheduled report goes to a colleague, who can stop it', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Reports' }).click();
  await page.getByRole('navigation', { name: 'Report list' }).getByRole('button', { name: 'Attendance by student' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Save or schedule' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Name *', { exact: true }).fill('Weekly attendance for the VP');
  await d.getByLabel('Email it to me').selectOption({ label: 'Every week' });
  await d.getByLabel('Day of the week').selectOption({ label: 'Friday' });
  await d.getByLabel('Also send it to').fill(`${vp.email}\n${faculty}`);
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d.getByText(`${faculty}: no active account here, or no permission to run this report`)).toBeVisible();
  await d.getByLabel('Also send it to').fill(vp.email);
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const saved = page.getByRole('region', { name: 'My saved reports' }).getByRole('listitem', { name: 'Weekly attendance for the VP' });
  await expect(saved).toContainText('Every Friday at 07:00');
  await expect(saved).toContainText('Also to Meera Kulkarni');

  await page.context().clearCookies();
  await signIn(page, vp.email, vp.password);
  await page.goto('/reports');
  const got = page.getByRole('region', { name: 'Sent to you' }).getByRole('listitem', { name: 'Weekly attendance for the VP' });
  await expect(got).toContainText('Attendance by student');
  await expect(got).toContainText(/From .+ · Excel · Every Friday at 07:00/);
  await got.getByRole('button', { name: 'Stop sending to me' }).click();
  await expect(page.getByText('You will no longer get Weekly attendance for the VP.')).toBeVisible();
  await expect(got).toBeHidden();
});
