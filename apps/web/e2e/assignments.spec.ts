import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the portal stories: Faculty One teaches COM101 to BCOM-2026 in the "Teaching term";
// Rohan Deshmukh has a portal password, but the office has just taken his access away.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const TITLE = 'Journal entries for March';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

/** A datetime-local value, `hours` from now, in this machine's time zone (the browser's too). */
const local = (hours: number) => {
  const d = new Date(Date.now() + hours * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal$/);
  await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Assignments' }).click();
}

async function openAssignment(page: Page) {
  await nav(page).getByRole('link', { name: 'Assignments', exact: true }).click();
  await page.getByRole('link', { name: TITLE }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
}

test('the office gives the student portal access again', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Rohan');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();
  const portal = page.getByRole('region', { name: 'Student portal' });
  await portal.getByRole('button', { name: 'Give portal access' }).click();
  await expect(portal).toContainText('Active');
});

test('the teacher sets an assignment for their class and publishes it', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Assignments', exact: true }).click();
  await page.getByRole('button', { name: 'New assignment' }).click();
  const d = page.getByRole('dialog');
  const cls = d.getByLabel('Class');
  await expect(cls.locator('option', { hasText: 'COM101' })).toHaveCount(1);
  await cls.selectOption((await cls.locator('option', { hasText: 'COM101' }).getAttribute('value'))!);
  await d.getByLabel('Title').fill(TITLE);
  await d.getByLabel('Instructions').fill('Pass journal entries for the five transactions discussed in class, with narrations.');
  await d.getByLabel('Maximum marks').fill('10');
  await d.getByLabel('Due at').fill(local(24));
  await d.getByLabel('Late work accepted until').fill(local(72));
  await d.getByLabel('Late penalty (%)').fill('10');
  await d.getByLabel('Files (at most)').fill('1');
  await d.getByRole('button', { name: 'Create draft' }).click();

  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  const details = page.getByRole('region', { name: 'Details' });
  await expect(details).toContainText('Draft');
  await expect(details).toContainText('a typed answer and up to 1 file (PDF; 10 MB each)');
  await expect(page.getByRole('region', { name: 'Class work' })).toContainText('Work handed in · 0 of 1');

  // The teacher adds the question sheet.
  const files = page.getByRole('region', { name: 'Files for students' });
  await files.getByLabel('Attach a file').setInputFiles({ name: 'March transactions.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(files.getByRole('link', { name: 'March transactions.pdf' })).toBeVisible();

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(details).toContainText('Published');
  // New assignments remind students a day before they are due, unless the teacher changes it.
  await expect(details).toContainText('24 hours before due, to those who have not handed in');
});

test('the student who has not handed in is reminded', async ({ page }) => {
  // The server's own run (every ten minutes) is done here at once.
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query('select asg.send_reminders(null)');
  await db.end();
  await asRohan(page);
  await page.goto('/portal/notifications');
  await expect(page.getByText(`Due soon: ${TITLE}`)).toBeVisible();
});

test('the student hands in an answer and a PDF from a phone', async ({ page }) => {
  await asRohan(page);
  const todo = page.getByRole('region', { name: 'To do' });
  await expect(todo).toContainText(TITLE);
  await expect(todo).toContainText('Not handed in');
  await todo.getByRole('link', { name: new RegExp(TITLE) }).click();
  // The teacher's question sheet downloads with the same bytes.
  const sheet = page.getByRole('list', { name: 'Files from your teacher' }).getByRole('link', { name: 'March transactions.pdf' });
  const dl = page.waitForEvent('download');
  await sheet.click();
  expect(readFileSync(await (await dl).path()).equals(PDF)).toBe(true);

  const form = page.getByRole('form', { name: 'Hand in' });
  await form.getByLabel('My answer').fill('Cash A/c Dr 50,000 To Capital A/c 50,000 (being capital introduced)');
  await form.getByLabel('Add a file').setInputFiles({ name: 'Rohan journal.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(form.getByText('Rohan journal.pdf')).toBeVisible();
  await form.getByRole('button', { name: 'Hand in' }).click();

  const work = page.getByRole('region', { name: 'My work' });
  await expect(work).toContainText('Handed in');
  await expect(work).toContainText('being capital introduced');
  await expect(work.getByRole('link', { name: 'Rohan journal.pdf' })).toBeVisible();
});

test('the teacher marks the work and returns it', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await openAssignment(page);
  const work = page.getByRole('region', { name: 'Class work' });
  await expect(work).toContainText('Work handed in · 1 of 1');
  await expect(page.getByRole('region', { name: 'Details' })).toContainText('to 1 student');
  const row = work.getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(row).toContainText('Handed in');
  await expect(row.getByRole('link', { name: 'Rohan journal.pdf' })).toBeVisible();

  // The file downloads as an attachment with the same bytes.
  const download = page.waitForEvent('download');
  await row.getByRole('link', { name: 'Rohan journal.pdf' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Rohan journal.pdf');
  expect(readFileSync(await file.path()).equals(PDF)).toBe(true);

  await row.getByRole('button', { name: 'Mark work of Rohan Deshmukh' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('region', { name: 'Answer' })).toContainText('being capital introduced');
  await d.getByLabel('Marks (out of 10)').fill('8.5');
  await d.getByLabel('Feedback for the student').fill('Correct entry. Write the narration in full.');
  await d.getByRole('button', { name: 'Save marks' }).click();
  await expect(row).toContainText('8.5 / 10');
  await expect(row).toContainText('Marked');

  await page.getByRole('button', { name: 'Return marked work (1)' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Return' }).click();
  await expect(row).toContainText('Returned');
});

test('the student sees the marks and feedback', async ({ page }) => {
  await asRohan(page);
  const past = page.getByRole('region', { name: 'Handed in and past' });
  await expect(past).toContainText('8.5/10');
  await past.getByRole('link', { name: new RegExp(TITLE) }).click();
  const work = page.getByRole('region', { name: 'My work' });
  await expect(work).toContainText('Returned');
  await expect(work).toContainText('8.5 / 10');
  await expect(work).toContainText('Write the narration in full.');
  await expect(page.getByRole('form', { name: 'Hand in' })).toHaveCount(0);
});
