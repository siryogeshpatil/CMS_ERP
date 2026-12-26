import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the notification stories: the admin sets up a grievance category, Rohan raises a
// confidential grievance from his phone, the admin handles it and Rohan accepts the outcome.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const SUBJECT = 'Unit test marks missing';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('region', { name: 'My details' })).toBeVisible();
}

test('the admin sets up a grievance category', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Grievance categories' }).click();
  await page.getByRole('button', { name: 'New category' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Code *').fill('ACAD');
  await d.getByLabel('Name *').fill('Academic');
  await d.getByLabel('Description').fill('Teaching, internal marks and exams');
  await d.getByLabel('Decide within (hours) *').fill('48');
  await d.getByLabel('Student may reopen within (days) *').fill('5');
  await d.getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('row', { name: 'Academic' });
  await expect(row).toContainText('2 days');
  await expect(row).toContainText('5 days');
  await expect(row).toContainText('Allowed');
});

test('Rohan raises a confidential grievance from his phone', async ({ page }) => {
  await asRohan(page);
  await page.getByRole('link', { name: 'My grievances' }).click();
  await page.getByRole('button', { name: 'Raise a grievance' }).click();
  const form = page.getByRole('form', { name: 'Raise a grievance' });
  await form.getByLabel('Category').selectOption({ label: 'Academic' });
  await expect(form).toContainText('A decision is due within 2 days.');
  await form.getByLabel('Subject').fill(SUBJECT);
  await form.getByLabel('What happened').fill('My COM101 unit test 1 marks are not shown in the portal.');
  await form.getByLabel(/Keep my name confidential/).check();
  await form.getByRole('button', { name: 'Submit' }).click();
  const g = page.getByRole('region', { name: 'Grievance' });
  await expect(g.getByRole('heading', { name: SUBJECT })).toBeVisible();
  await expect(g).toContainText('your name is confidential');
  await expect(g).toContainText('Open');
  await expect(page.getByRole('list', { name: 'History' })).toContainText('You raised the grievance');
  // He adds a screenshot of the empty marks page.
  await g.getByLabel('Add a file').setInputFiles({ name: 'Marks page.png', mimeType: 'image/png', buffer: PNG });
  await expect(g.getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Marks page.png' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'History' })).toContainText('Attached a file: Marks page.png');
});

test('the admin takes it up, replies and resolves it without seeing who raised it, then reveals it with a reason', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Grievances', exact: true }).click();
  const item = page.getByRole('listitem', { name: SUBJECT });
  await expect(item).toContainText('Confidential');
  await expect(item).not.toContainText('Rohan');
  await item.getByRole('link').click();
  const details = page.getByRole('region', { name: 'Details' });
  await expect(details).toContainText('Confidential');
  // The screenshot downloads with the same bytes, and nothing says who sent it.
  const dl = page.waitForEvent('download');
  await details.getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Marks page.png' }).click();
  expect(readFileSync(await (await dl).path()).equals(PNG)).toBe(true);
  await expect(details).not.toContainText('Rohan');

  await page.getByRole('button', { name: 'Take up' }).click();
  await expect(details).toContainText('Being looked into');
  await page.getByRole('button', { name: 'Internal note' }).click();
  await page.getByRole('dialog').getByLabel('Message').fill('The COM101 sheet was never submitted.');
  await page.getByRole('dialog').getByRole('button', { name: 'Send' }).click();
  await page.getByRole('button', { name: 'Reply to student' }).click();
  await page.getByRole('dialog').getByLabel('Message').fill('We are checking with your teacher.');
  await page.getByRole('dialog').getByRole('button', { name: 'Send' }).click();
  const history = page.getByRole('list', { name: 'History' });
  await expect(history).toContainText('added an internal note');
  await expect(history).toContainText('staff only');
  await page.getByRole('button', { name: 'Resolve' }).click();
  await page.getByRole('dialog').getByLabel(/Action taken/).fill('The marks are now uploaded and visible in your portal.');
  await page.getByRole('dialog').getByRole('button', { name: 'Resolve' }).click();
  await expect(details).toContainText('Resolved');
  await expect(details).toContainText('The marks are now uploaded');

  await page.getByRole('button', { name: 'Reveal identity' }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Follow-up meeting with the student');
  await page.getByRole('dialog').getByRole('button', { name: 'Reveal' }).click();
  await expect(details).toContainText('Rohan Deshmukh');
});

test('Rohan sees the action taken, not the internal note, and accepts it', async ({ page }) => {
  await asRohan(page);
  await page.getByRole('link', { name: /^Notifications, \d+ unread$/ }).click();
  const inbox = page.getByRole('list', { name: 'Notifications' });
  await inbox.getByRole('button', { name: /: resolved/ }).click();
  await expect(page).toHaveURL(/\/portal\/grievances\/[0-9a-f-]+$/);
  await expect(page.getByRole('region', { name: 'Action taken' })).toContainText('The marks are now uploaded and visible in your portal.');
  const updates = page.getByRole('list', { name: 'History' });
  await expect(updates).toContainText('We are checking with your teacher.');
  await expect(updates).not.toContainText('never submitted');
  await page.getByRole('button', { name: 'Accept and close' }).click();
  await page.getByLabel('How satisfied are you with the outcome?').selectOption('5');
  await page.getByRole('button', { name: 'Close grievance' }).click();
  await expect(page.getByRole('region', { name: 'Grievance' })).toContainText('Closed');
});

test('the action-taken report counts it without naming the student', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Grievance report' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('Raised1');
  await expect(summary).toContainText('Resolved1');
  await expect(summary).toContainText('Average satisfaction5');
  const rows = page.getByRole('table', { name: 'Action taken' });
  await expect(rows).toContainText(SUBJECT);
  await expect(rows).toContainText('The marks are now uploaded');
  await expect(page.locator('main')).not.toContainText('Rohan');
});
