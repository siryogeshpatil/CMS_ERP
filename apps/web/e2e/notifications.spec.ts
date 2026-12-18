import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the feedback stories. By now Rohan Deshmukh has been told about the online exam,
// its results, the assignment and the feedback form; the stories below add announcements.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

async function announce(page: Page, to: string, title: string, body: string, batch?: string) {
  await page.getByRole('button', { name: 'New announcement' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('To').selectOption(to);
  if (batch) {
    const b = d.getByLabel('Batch');
    await expect(b.locator('option', { hasText: batch })).toHaveCount(1);
    await b.selectOption((await b.locator('option', { hasText: batch }).getAttribute('value'))!);
  }
  await d.getByLabel('Title').fill(title);
  await d.getByLabel('Message').fill(body);
  await d.getByRole('button', { name: 'Save draft' }).click();
  const item = page.getByRole('listitem', { name: title });
  await expect(item).toContainText('Draft');
  await item.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(item).toContainText('Published');
  return item;
}

test('the admin announces to one batch of students and to staff', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Announcements', exact: true }).click();
  const students = await announce(page, 'students', 'Practical exam on Monday', 'Bring your journal. Lab 2 at 10:00.', 'BCOM-2026');
  await expect(students).toContainText('Students of BCOM-2026');
  await expect(students).toContainText('sent to 1 · read by 0');
  await announce(page, 'staff', 'Staff meeting', 'Friday at 16:00 in the board room.');
});

test('the student finds the announcement and earlier news behind the bell', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: /^Notifications, \d+ unread$/ }).click();
  const inbox = page.getByRole('list', { name: 'Notifications' });
  await expect(inbox.getByRole('listitem', { name: 'Practical exam on Monday' })).toContainText('Bring your journal');
  await expect(inbox.getByRole('listitem', { name: 'Online exam: COM101 Online quiz 1' })).toBeVisible();
  await expect(inbox.getByRole('listitem', { name: 'New assignment: Journal entries for March' })).toBeVisible();
  await expect(inbox.getByRole('listitem', { name: 'Feedback: COM101 end of term' })).toBeVisible();
  await expect(inbox).not.toContainText('Staff meeting');

  // A notification opens what it is about.
  await inbox.getByRole('button', { name: /Results released: COM101 Online quiz 1/ }).click();
  await expect(page).toHaveURL(/\/portal\/exams\/[0-9a-f-]+$/);
  await page.goBack();
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
});

test('staff see the staff announcement, and the admin sees who has read theirs', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await page.getByRole('link', { name: /^Notifications, \d+ unread$/ }).click();
  await expect(page.getByRole('list', { name: 'Notifications' }).getByRole('listitem', { name: 'Staff meeting' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Notifications' })).not.toContainText('Practical exam on Monday');

  await page.context().clearCookies();
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Announcements', exact: true }).click();
  await expect(page.getByRole('listitem', { name: 'Practical exam on Monday' })).toContainText('read by 1');
});
