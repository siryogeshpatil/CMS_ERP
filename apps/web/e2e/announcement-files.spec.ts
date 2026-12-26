import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the category approval stories. The office attaches the exam form to an announcement for students, publishes it,
// and Tanvi downloads the form from her notifications on her phone.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'Exam form for the April session';
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

test('the office attaches a form to an announcement and Tanvi downloads it on her phone', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Announcements' }).click();
  await page.getByRole('button', { name: 'New announcement' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('To').selectOption('students');
  await d.getByLabel('Title').fill(TITLE);
  await d.getByLabel('Message').fill('Fill in the attached form and hand it in at the office by Friday.');
  await d.getByRole('button', { name: 'Save draft' }).click();
  const item = page.getByRole('listitem', { name: TITLE });
  await expect(item).toContainText('Draft');
  await item.getByLabel(`Attach a file to ${TITLE}`).setInputFiles({ name: 'Exam form.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(item.getByRole('link', { name: 'Exam form.pdf' })).toBeVisible();
  await item.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(item).toContainText('Published');
  await expect(item.getByLabel(`Attach a file to ${TITLE}`)).toHaveCount(0);

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(tanvi.email);
  await phone.getByLabel('Password').fill(tanvi.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto('/portal/notifications');
  const notice = phone.getByRole('listitem', { name: TITLE });
  await expect(notice).toContainText('1 file is attached');
  const dl = phone.waitForEvent('download');
  await notice.getByRole('link', { name: 'Exam form.pdf' }).click();
  const file = readFileSync(await (await dl).path()).toString('latin1');
  expect(file.startsWith('%PDF')).toBe(true);
});
