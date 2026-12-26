import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the income tax stories. The office adds earned leave that carries forward up to five
// days and is pro-rated for new joiners, previews what last year leaves to carry, and closes it.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';
const LAST = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 4)) - 1;

test('the office carries unused earned leave into the new year', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Leave types and rules' }).click();
  await expect(page.getByRole('heading', { name: 'Leave types and rules' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New leave type' }).click();
  const d = page.getByRole('dialog', { name: 'New leave type' });
  await d.getByLabel('Code').fill('EL');
  await d.getByLabel('Name').fill('Earned leave');
  await d.getByLabel('Days a year').fill('12');
  await d.getByLabel('At the year end').selectOption('limit');
  await d.getByLabel('Most days carried forward').fill('5');
  await d.getByLabel('Staff who join during the year').check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('row', { name: 'Earned leave' })).toContainText('up to 5 unused days carry forward · pro-rated for new joiners');

  const y = page.getByRole('region', { name: 'Year end' });
  await y.getByLabel('Leave year').fill(String(LAST));
  await expect(y).toContainText(`The ${LAST} leave year ended on ${LAST}-12-31.`);
  // Faculty One has been on the staff since 2020 and took no earned leave, so five of twelve carry.
  const row = y.getByRole('table', { name: 'Carry forward' }).getByRole('row').filter({ hasText: 'Faculty One' }).filter({ hasText: 'EL' });
  await expect(row.getByRole('cell')).toHaveText([/Faculty One/, 'EL', '12', '5']);
  await y.getByRole('button', { name: `Close ${LAST} and carry leave forward` }).click();
  await expect(y.getByRole('status')).toContainText('carry-forward');
  await expect(y).toContainText('Closed');
  await expect(y.getByRole('button', { name: /Close/ })).toHaveCount(0);
});
