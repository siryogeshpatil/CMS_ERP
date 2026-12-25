import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the electives stories. Tanvi Joshi is an active BCOM-2026 student with no division;
// division A exists from the students stories. Demo Engineering College is the group's other college.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());

async function openTanvi(page: Page) {
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Tanvi');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Tanvi Joshi/ }).getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Tanvi Joshi' })).toBeVisible();
}

test('the office moves Tanvi into division A', async ({ page }) => {
  await asAdmin(page);
  await openTanvi(page);
  const card = page.getByRole('article', { name: 'BCOM enrolment' });
  await card.getByRole('button', { name: 'Transfer' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Move to').selectOption({ label: 'Another division of the same batch' });
  await d.getByLabel('Division').selectOption({ label: 'Division A' });
  await d.getByLabel('Reason').fill('Moved to the morning division');
  await d.getByRole('button', { name: 'Transfer' }).click();
  await expect(d).toBeHidden();
  await expect(card).toContainText('BCOM-2026 · Division A');
});

test('the office asks the engineering college to take Tanvi, and that college turns it down', async ({ page }) => {
  await asAdmin(page);
  await openTanvi(page);
  const card = page.getByRole('article', { name: 'BCOM enrolment' });
  await card.getByRole('button', { name: 'Transfer' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Move to').selectOption({ label: 'Another college of the group' });
  await d.getByLabel('College').selectOption({ label: 'Demo Engineering College' });
  await d.getByLabel('Reason').fill('Wants to switch to engineering');
  await d.getByRole('button', { name: 'Transfer' }).click();
  await expect(d).toBeHidden();
  // Until the other college decides, she stays enrolled here.
  await expect(card).toContainText('Admitted');

  await nav(page).getByRole('link', { name: 'Transfers', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Engineering College' });
  const item = page.getByRole('list', { name: 'Transfers' }).getByRole('listitem', { name: 'Tanvi Joshi' });
  await expect(item).toContainText('Between colleges: Demo Arts and Commerce College BCOM-2026 division A → Demo Engineering College');
  await expect(item).toContainText('Waiting');
  await item.getByRole('button', { name: 'Accept and place' }).click();
  const place = page.getByRole('dialog');
  await expect(place.getByRole('heading', { name: 'Place Tanvi Joshi' })).toBeVisible();
  await expect(place).toContainText('No passed subjects in published results.');
  await place.getByRole('button', { name: 'Cancel' }).click();
  await item.getByRole('button', { name: 'Turn down' }).click();
  const no = page.getByRole('dialog');
  await no.getByLabel('Note').fill('No engineering seats left this year');
  await no.getByRole('button', { name: 'Turn down' }).click();
  await expect(no).toBeHidden();
  await expect(item).toContainText('Turned down');

  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByLabel('Show').selectOption({ label: 'From this college' });
  const out = page.getByRole('list', { name: 'Transfers' }).getByRole('listitem', { name: 'Tanvi Joshi' }).filter({ hasText: 'Between colleges' });
  await expect(out).toContainText('Note: No engineering seats left this year');
});
