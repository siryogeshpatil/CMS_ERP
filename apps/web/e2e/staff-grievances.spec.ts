import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Faculty One raises a grievance from My HR in the Academic category (grievances story), with a photo of the room;
// the office sees it is from a member of staff, resolves it, and Faculty One accepts the outcome.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const SUBJECT = 'No projector in room 14';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

test('Faculty One raises a grievance from My HR', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await page.goto('/my-hr');
  await page.getByRole('link', { name: 'My grievances' }).first().click();
  await page.getByRole('button', { name: 'Raise a grievance' }).click();
  const form = page.getByRole('form', { name: 'Raise a grievance' });
  await form.getByLabel('Category').selectOption({ label: 'Academic' });
  await form.getByLabel('Subject').fill(SUBJECT);
  await form.getByLabel('What happened').fill('Room 14 has had no working projector since the start of term, so slides cannot be shown.');
  await form.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('heading', { name: SUBJECT })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Grievance' })).toContainText('Open');
  await page.getByLabel('Add a file').setInputFiles({ name: 'Room 14.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(page.getByRole('region', { name: 'Grievance' }).getByRole('link', { name: 'Room 14.pdf' })).toBeVisible();
});

test('the office sees it is from staff and resolves it, and Faculty One accepts it', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Grievances', exact: true }).click();
  const item = page.getByRole('listitem', { name: SUBJECT });
  await expect(item).toContainText('Faculty One (staff FAC-01)');
  await item.getByRole('link').click();
  const details = page.getByRole('region', { name: 'Details' });
  await expect(details).toContainText('staff FAC-01');
  const dl = page.waitForEvent('download');
  await details.getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Room 14.pdf' }).click();
  expect(readFileSync(await (await dl).path()).equals(PDF)).toBe(true);
  await page.getByRole('button', { name: 'Resolve' }).click();
  await page.getByRole('dialog').getByLabel(/Action taken/).fill('A new projector was fitted in room 14.');
  await page.getByRole('dialog').getByRole('button', { name: 'Resolve' }).click();
  await expect(details).toContainText('Resolved');

  const mine = await browser.newPage();
  await signIn(mine, faculty.email, faculty.password);
  await mine.goto('/my-hr/grievances');
  await mine.getByRole('listitem', { name: SUBJECT }).getByRole('link').click();
  await expect(mine.getByRole('region', { name: 'Action taken' })).toContainText('A new projector was fitted in room 14.');
  await mine.getByRole('button', { name: 'Accept and close' }).click();
  await mine.getByLabel('How satisfied are you with the outcome?').selectOption('5');
  await mine.getByRole('button', { name: 'Close grievance' }).click();
  await expect(mine.getByRole('region', { name: 'Grievance' })).toContainText('Closed');
});
