import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the hall ticket and donation receipt check stories. The college marks a photograph as the student's photo, the office adds and verifies
// Rohan's, and his hall ticket from the exam session stories now prints it.
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const SESSION = 'December 2026 end-semester';
// A small baseline JPEG header: 40 x 30, three colour components.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 30, 0x00, 40, 0x03, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

test('a verified photo is printed on the hall ticket', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Document types' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Add document type' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('photo');
  await d.getByLabel('Name').fill('Photograph');
  await d.getByLabel("The student's photo (printed on hall tickets once verified)").check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('list', { name: 'Document types' }).getByRole('listitem', { name: 'Photograph' })).toContainText('photo on hall tickets');

  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Rohan');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();
  const docs = page.getByRole('region', { name: 'Documents' });
  await docs.getByLabel('File for Photograph').setInputFiles({ name: 'Rohan.jpg', mimeType: 'image/jpeg', buffer: JPEG });
  const photo = docs.getByRole('listitem', { name: 'Photograph' });
  await expect(photo).toContainText('Rohan.jpg');
  await photo.getByRole('button', { name: 'Verify' }).click();
  await expect(photo).toContainText('Verified');

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(rohan.email);
  await phone.getByLabel('Password').fill(rohan.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto('/portal/hall-tickets');
  const download = phone.waitForEvent('download');
  await phone.getByRole('region', { name: SESSION }).getByRole('link', { name: 'Download hall ticket' }).click();
  const pdf = readFileSync(await (await download).path(), 'latin1');
  expect(pdf).toContain('/Im1 Do');
  expect(pdf).toContain('/Subtype /Image /Width 40 /Height 30');
});
