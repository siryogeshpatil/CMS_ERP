import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after report-recipients. HR uploads Faculty One's photo and prints the staff identity cards for the college;
// Faculty One downloads their own card from My HR, and a gate desk checks it online.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
// A 4 by 5 pixel PNG standing in for a passport photo.
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAFCAIAAADtz9qMAAAAEElEQVR4nGPQCFgARwxkcAC97xXhQOAZuQAAAABJRU5ErkJggg==', 'base64');

test('HR prints a staff identity card with a photo, and the teacher downloads and checks it', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Staff', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  const all = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Print identity cards' }).click();
  expect(readFileSync(await (await all).path(), 'latin1')).toContain('Staff identity card');

  await page.getByRole('link', { name: 'Faculty One' }).click();
  const card = page.getByRole('region', { name: 'Identity card' });
  await expect(card).toContainText('No photo');
  await card.getByLabel('Upload photo of Faculty One').setInputFiles({ name: 'faculty-one.png', mimeType: 'image/png', buffer: PHOTO });
  await expect(page.getByText('Photo saved for the identity card.')).toBeVisible();
  await expect(card.getByRole('img', { name: 'Photo of Faculty One' })).toBeVisible();
  const office = page.waitForEvent('download');
  await card.getByRole('link', { name: 'Download identity card' }).click();
  const printed = readFileSync(await (await office).path(), 'latin1');
  expect(printed).toContain('/Im1 Do');
  const code = printed.match(/Check code ([0-9A-F]{12})/)![1];

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await signIn(phone, faculty.email, faculty.password);
  await phone.goto('/my-hr');
  const mine = phone.waitForEvent('download');
  await phone.getByRole('link', { name: 'My identity card' }).click();
  expect(readFileSync(await (await mine).path(), 'latin1')).toContain(`Check code ${code}`);

  const desk = await browser.newPage();
  await desk.goto(`/verify?number=FAC-01&code=${code}`);
  const result = desk.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('This identity card is genuine. The person works here.');
  await expect(result).toContainText('Faculty One');
  await expect(result).toContainText('Assistant Professor');
});
