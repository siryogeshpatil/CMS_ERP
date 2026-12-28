import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the identity card story. The library prints barcode labels for the copy of Wings of Fire catalogued in the library
// story, on a sheet with two labels already used, and then the labels for every copy added today.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('the library prints barcode labels for its copies', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Catalogue' }).click();
  await page.getByLabel('Search').fill('Wings of Fire');
  await page.getByRole('link', { name: 'Wings of Fire' }).click();
  await page.getByRole('button', { name: 'Print labels' }).click();
  let d = page.getByRole('dialog', { name: 'Print barcode labels' });
  await d.getByLabel('Labels already used on the first sheet').fill('2');
  let download = page.waitForEvent('download');
  await d.getByRole('link', { name: 'Download labels' }).click();
  let pdf = readFileSync(await (await download).path(), 'latin1');
  expect(pdf).toContain('(BK-0001) Tj');
  expect(pdf).toContain('923.7 KAL  Wings of Fire');
  await d.getByRole('button', { name: 'Close' }).click();

  await nav(page).getByRole('link', { name: 'Catalogue' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Print labels' }).click();
  d = page.getByRole('dialog', { name: 'Print barcode labels' });
  await expect(d.getByLabel('Copies added on')).not.toHaveValue('');
  download = page.waitForEvent('download');
  await d.getByRole('link', { name: 'Download labels' }).click();
  pdf = readFileSync(await (await download).path(), 'latin1');
  expect(pdf).toContain('(BK-0001) Tj');

  // A sheet of 65 small labels, then the library's own sheet given by its measurements.
  await d.getByLabel('Label sheet').selectOption({ label: 'A4, 65 labels (38.1 x 21.2 mm, 5 x 13)' });
  await expect(d.getByText('0 to 64; printing starts after them.')).toBeVisible();
  download = page.waitForEvent('download');
  await d.getByRole('link', { name: 'Download labels' }).click();
  expect(readFileSync(await (await download).path(), 'latin1')).toContain('(BK-0001) Tj');

  await d.getByLabel('Label sheet').selectOption({ label: 'Another sheet: enter its measurements' });
  await expect(d.getByText('Enter the sheet\'s measurements to download its labels.')).toBeVisible();
  const m = d.getByRole('group', { name: 'Sheet measurements' });
  for (const [label, value] of [['Labels across', '3'], ['Labels down', '4'], ['Label width (mm)', '99'], ['Label height (mm)', '57'], ['Top margin (mm)', '15'], ['Left margin (mm)', '4.5'], ['Gap between columns (mm)', '3']]) {
    await m.getByLabel(label, { exact: true }).fill(value);
  }
  await expect(d.getByRole('alert')).toContainText('These labels are wider than the page.');
  await m.getByLabel('Labels across', { exact: true }).fill('2');
  await expect(d.getByRole('alert')).toHaveCount(0);
  download = page.waitForEvent('download');
  await d.getByRole('link', { name: 'Download labels' }).click();
  expect(readFileSync(await (await download).path(), 'latin1')).toContain('(BK-0001) Tj');

  // The sheet is remembered on this device for next time.
  await d.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Print labels' }).click();
  await expect(page.getByRole('dialog', { name: 'Print barcode labels' }).getByLabel('Label sheet')).toHaveValue('custom');
  await expect(page.getByRole('group', { name: 'Sheet measurements' }).getByLabel('Labels across', { exact: true })).toHaveValue('2');
});
