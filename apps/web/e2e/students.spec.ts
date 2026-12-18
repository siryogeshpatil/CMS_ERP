import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { verhoeffDigit } from '../../api/src/stu/identity';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the academics stories, which published BCOM version 2026 at the demo college.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const base = '98765432101';
const AADHAAR = base + verhoeffDigit(base);
const COLLEGE = 'Demo Arts and Commerce College';

test('the admin sets up a category, a batch and a division', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Reservation categories', exact: true }).click();
  await page.getByRole('button', { name: 'New category' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
  await d.getByRole('textbox', { name: 'Code *', exact: true }).fill('OPEN');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Open category');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('cell', { name: 'Open category', exact: true })).toBeVisible();

  await nav(page).getByRole('link', { name: 'Programmes', exact: true }).click();
  await page.getByRole('link', { name: 'Versions' }).first().click();
  await page.getByRole('link', { name: 'Structure' }).first().click();
  const batches = page.getByRole('region', { name: 'Batches' });
  await batches.getByRole('button', { name: 'New batch' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('BCOM-2026');
  await d.getByLabel('Name').fill('BCom first year 2026');
  await d.getByLabel('Admission year').fill('2026');
  await d.getByRole('button', { name: 'Create' }).click();
  await batches.getByRole('link', { name: 'BCOM-2026' }).click();

  await expect(page.getByRole('heading', { name: 'BCOM-2026 · BCom first year 2026' })).toBeVisible();
  await page.getByRole('button', { name: 'Add division' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Division').fill('A');
  await d.getByLabel('Seats').fill('60');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('region', { name: 'Divisions' })).toContainText('0 of 60 seats');
});

test('the admin creates a student record with consent and an encrypted Aadhaar number', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();

  // A minor cannot consent for themselves; the reason is shown.
  await page.getByRole('button', { name: 'New student' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('First name').fill('Ravi');
  await d.getByLabel('Date of birth').fill('2012-01-01');
  await d.getByLabel('Gender').selectOption({ label: 'Male' });
  await d.getByLabel('Notice version shown').fill('PN-2026-01');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(d.getByText(/under 18/)).toBeVisible();
  await d.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'New student' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('First name').fill('Asha');
  await d.getByLabel('Last name').fill('Patil');
  await d.getByLabel('Date of birth').fill('2005-03-14');
  await d.getByLabel('Gender').selectOption({ label: 'Female' });
  await d.getByLabel('Category').selectOption({ label: 'OPEN · Open category' });
  await d.getByLabel('Mobile').fill('9876543210');
  await d.getByLabel('Aadhaar number').fill(AADHAAR);
  await d.getByLabel('Notice version shown').fill('PN-2026-01');
  await d.getByRole('button', { name: 'Create' }).click();

  await expect(page.getByRole('heading', { name: 'Asha Patil' })).toBeVisible();
  const details = page.getByRole('region', { name: 'Personal details' });
  await expect(details).toContainText(`XXXX XXXX ${AADHAAR.slice(-4)}`);
  await expect(page.getByText(AADHAAR)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Consent' })).toContainText('Notice PN-2026-01');

  const guardians = page.getByRole('region', { name: 'Guardians' });
  await guardians.getByRole('button', { name: 'Add guardian' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Relation').fill('Mother');
  await d.getByLabel('Name').fill('Sunita Patil');
  await d.getByLabel('Primary contact').check();
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(guardians).toContainText('Sunita Patil');

  const edu = page.getByRole('region', { name: 'Previous education' });
  await edu.getByRole('button', { name: 'Add qualification' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Level').selectOption({ label: 'Higher secondary (12th)' });
  await d.getByLabel('Qualification').fill('HSC Commerce');
  await d.getByLabel('Board or university').fill('Maharashtra State Board');
  await d.getByLabel('Year of passing').fill('2023');
  await d.getByLabel('Marks obtained').fill('512');
  await d.getByLabel('Out of').fill('600');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(edu).toContainText('512/600 (85.33%)');
});

test('the admin enrols the student and records status changes with reasons', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Asha');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Asha Patil/ }).getByRole('link').click();

  await page.getByRole('button', { name: 'Enrol', exact: true }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
  await d.getByLabel('Batch').selectOption({ label: 'BCOM-2026 · BCom first year 2026' });
  await d.getByLabel('Division').selectOption({ label: 'A (0/60)' });
  await d.getByLabel('Admitted on').fill('2026-06-20');
  await d.getByRole('button', { name: 'Enrol' }).click();
  await expect(d).toBeHidden();

  const card = page.getByRole('article', { name: 'BCOM enrolment' });
  await expect(card).toContainText('Admitted');
  await expect(card).toContainText('CBCS regulations 2026 v1');
  await expect(card).toContainText('BCOM-2026 · Division A');

  const change = async (status: string, reason?: string) => {
    await card.getByRole('button', { name: 'Change status' }).click();
    const s = page.getByRole('dialog');
    await s.getByLabel('New status').selectOption({ label: status });
    if (reason) await s.getByLabel('Reason').fill(reason);
    await s.getByRole('button', { name: 'Save' }).click();
    return s;
  };
  await expect((await change('Active'))).toBeHidden();
  await expect(card.getByText('Active', { exact: true })).toBeVisible();

  const refused = await change('Detained');
  await expect(refused.getByText(/reason is required/i)).toBeVisible();
  await refused.getByLabel('Reason').fill('Attendance below the required minimum');
  await refused.getByRole('button', { name: 'Save' }).click();
  await expect(refused).toBeHidden();
  await expect(card.getByRole('list', { name: 'Status history' })).toContainText('Active → Detained (Attendance below the required minimum)');

  // The batch page counts the student in division A.
  await nav(page).getByRole('link', { name: 'Batches', exact: true }).click();
  await page.getByRole('link', { name: 'Divisions' }).first().click();
  await expect(page.getByRole('region', { name: 'Divisions' })).toContainText('1 of 60 seats');
});
