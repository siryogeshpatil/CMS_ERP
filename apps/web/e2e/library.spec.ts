import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the fee stories. The admin sets the college's lending rules, catalogues a book and
// a digital resource, issues the book to Rohan at the circulation desk, takes it back damaged and
// collects the damage charge with a receipt. Rohan sees it all, and finds the e-resource, on his phone.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

test('the admin sets the lending rules and catalogues a book and an e-resource', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Library settings' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const general = page.getByRole('form', { name: 'Opening days and charges' });
  await general.getByRole('checkbox', { name: 'Sunday' }).check();
  await general.getByLabel('Remind days before due').fill('2');
  await general.getByLabel('Processing fee for lost items').fill('50');
  await general.getByRole('button', { name: 'Save' }).click();
  await expect(general).toContainText('Saved');

  const rules = page.getByRole('form', { name: 'Lending rules for students' });
  await expect(rules).toContainText('Not set yet');
  for (const [label, value] of [
    ['items at a time', '3'], ['loan days', '14'], ['renewals', '1'], ['reservations', '2'], ['days a reserved copy is held', '3'],
    ['fine per day late', '2'], ['grace days', '1'], ['most fine per item', '100'],
  ]) {
    await rules.getByLabel(`Students: ${label}`).fill(value);
  }
  await rules.getByRole('button', { name: 'Save rules for students' }).click();
  await expect(page.getByRole('form', { name: 'Lending rules for students' })).not.toContainText('Not set yet');

  await nav(page).getByRole('link', { name: 'Catalogue' }).click();
  await page.getByRole('button', { name: 'New title' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Title *').fill('Wings of Fire');
  await d.getByLabel('Authors').fill('A. P. J. Abdul Kalam\nArun Tiwari');
  await d.getByLabel('Publisher').fill('Universities Press');
  await d.getByLabel('ISBN').fill('978-81-7371-146-6');
  await d.getByLabel('Call number').fill('923.7 KAL');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Wings of Fire' })).toBeVisible();
  await page.getByRole('button', { name: 'Add copies' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Accession no.').fill('BK-0001');
  await d.getByLabel('Price (₹)').fill('350');
  await d.getByLabel('Shelf').fill('B2');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('row', { name: 'BK-0001' })).toContainText('On the shelf');

  await nav(page).getByRole('link', { name: 'Catalogue' }).click();
  await page.getByRole('button', { name: 'New title' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Type').selectOption('database');
  await d.getByLabel('Title *').fill('National Digital Library of India');
  await d.getByLabel('Link (https)').fill('https://ndl.iitkgp.ac.in/');
  await d.getByLabel('How to get in').fill('Sign in with your college email');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Copies' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'https://ndl.iitkgp.ac.in/' })).toBeVisible();
});

test('the circulation desk issues the book to Rohan, takes it back damaged and collects the charge', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Circulation desk' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Find a borrower').fill('Rohan');
  await page.getByRole('button', { name: 'Find' }).click();
  await page.getByRole('listitem').filter({ hasText: 'Rohan Deshmukh' }).getByRole('button', { name: 'Select' }).click();
  await page.getByLabel('Issue accession no.').fill('bk-0001');
  await page.getByRole('button', { name: 'Issue', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(/Issued Wings of Fire to Rohan Deshmukh, due \d{4}-\d{2}-\d{2}\./);
  await expect(page.getByRole('listitem', { name: 'Wings of Fire' })).toContainText('BK-0001');

  await page.getByLabel('Return accession no.').fill('BK-0001');
  await page.getByLabel('Damage charge (₹)').fill('100');
  await page.getByLabel('Note').fill('Cover torn');
  await page.getByRole('button', { name: 'Return', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Returned Wings of Fire from Rohan Deshmukh. Damage charged');

  await nav(page).getByRole('link', { name: 'Library fines' }).click();
  const row = page.getByRole('row', { name: /Rohan Deshmukh Damage/ });
  await expect(row).toContainText('₹100.00');
  await row.getByRole('button', { name: 'Collect' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Paid by').selectOption('cash');
  await d.getByRole('button', { name: 'Collect and print receipt' }).click();
  const receipt = page.getByRole('article', { name: 'Receipt' });
  await expect(receipt).toContainText('Library fine receipt');
  await expect(receipt).toContainText('Rohan Deshmukh');
  await expect(receipt).toContainText('Wings of Fire (BK-0001)');
  await expect(receipt).toContainText('Amount ₹100.00');
});

test('Rohan sees his library record and finds the e-resource on his phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('region', { name: 'On loan' })).toContainText('Nothing on loan.');
  const fines = page.getByRole('region', { name: 'Fines' });
  await expect(fines).toContainText('Damage: Wings of Fire');
  await expect(fines).toContainText('Paid');
  await page.getByText('Borrowing history').click();
  await expect(page.getByText(/Wings of Fire · returned/)).toBeVisible();

  const catalogue = page.getByRole('region', { name: 'Catalogue' });
  await catalogue.getByLabel('Title, author or subject').fill('digital library');
  await catalogue.getByRole('button', { name: 'Search' }).click();
  const hit = catalogue.getByRole('listitem', { name: 'National Digital Library of India' });
  await expect(hit.getByRole('link', { name: 'Open online' })).toHaveAttribute('href', 'https://ndl.iitkgp.ac.in/');
  await expect(hit).toContainText('Sign in with your college email');
  await catalogue.getByLabel('Title, author or subject').fill('kalam');
  await catalogue.getByRole('button', { name: 'Search' }).click();
  await expect(catalogue.getByRole('listitem', { name: 'Wings of Fire' })).toContainText('Not available'); // the only copy is set aside as damaged

  await fines.getByRole('link', { name: /LIB/ }).click();
  await expect(page.getByRole('article', { name: 'Receipt' })).toContainText('Amount ₹100.00');
});

test('the library report shows the damage charge collected', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Library report' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByRole('region', { name: 'Circulation' })).toContainText('Issued1');
  await expect(page.getByRole('row', { name: 'Damage' })).toContainText('₹100.00');
  await expect(page.getByRole('region', { name: 'Collection' })).toContainText('Damaged: 1');
});
