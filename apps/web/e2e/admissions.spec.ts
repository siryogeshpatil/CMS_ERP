import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the students stories, which created the OPEN category and batch BCOM-2026.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const CYCLE = 'BCom admissions 2026';

async function openCycle(page: Page) {
  await nav(page).getByRole('link', { name: 'Admission cycles', exact: true }).click();
  await page.getByRole('link', { name: CYCLE }).click();
  await expect(page.getByRole('heading', { name: CYCLE })).toBeVisible();
}

async function confirm(page: Page, label: string, reason?: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  const d = page.getByRole('dialog');
  if (reason) await d.getByLabel('Reason').fill(reason);
  await d.getByRole('button', { name: label, exact: true }).click();
  await expect(d).toBeHidden();
}

test('the admin sets up an admission cycle with rules and seats, then opens it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Admission cycles', exact: true }).click();
  await page.getByRole('button', { name: 'New cycle' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
  await d.getByLabel('Batch to enrol into').selectOption({ label: 'BCOM-2026 · BCom first year 2026' });
  await d.getByLabel('Code').fill('BCOM-ADM-2026');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill(CYCLE);
  await d.getByLabel('Applications open').fill(day(-1));
  await d.getByLabel('Applications close').fill(day(30));
  await d.getByLabel('Privacy notice version').fill('PN-ADM-2026');
  await d.getByLabel('Accept applications from the public form').check();
  // The rules arrive pre-filled from the template.
  await expect(d.getByLabel('Rules (JSON)')).toHaveValue(/qualifying_percentage/);
  await d.getByRole('button', { name: 'Create draft' }).click();

  await expect(page.getByRole('heading', { name: CYCLE })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Rules' })).toContainText('Qualifying examination percentage at least 45');

  // A cycle cannot open without seats.
  await page.getByRole('button', { name: 'Open for applications' }).click();
  let c = page.getByRole('dialog');
  await c.getByRole('button', { name: 'Open for applications' }).click();
  await expect(c.getByText(/seat matrix/i)).toBeVisible();
  await c.getByRole('button', { name: 'Cancel' }).click();

  const seats = page.getByRole('region', { name: 'Seat matrix' });
  await seats.getByLabel('Seats: Open (any category, on merit)').fill('1');
  await seats.getByRole('button', { name: 'Save seats' }).click();
  await expect(page.getByText('Seat matrix saved.')).toBeVisible();
  await expect(seats.getByRole('heading', { name: 'Seats (1)' })).toBeVisible();

  await confirm(page, 'Open for applications');
  await expect(page.getByText('Open', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Rules' })).toContainText('Frozen while the cycle is in use');
});

test('an applicant applies on the public form and checks the status with the private link', async ({ page }) => {
  await page.goto('/apply');
  const card = page.getByRole('article').filter({ hasText: CYCLE });
  await expect(card).toContainText('Demo Arts and Commerce College');
  await card.getByRole('button', { name: 'Apply' }).click();

  const form = page.getByRole('form', { name: 'Application form' });
  await form.getByLabel('First name').fill('Meera');
  await form.getByLabel('Last name').fill('Kulkarni');
  await form.getByLabel('Date of birth').fill('2006-05-01');
  await form.getByLabel('Gender').selectOption({ label: 'Female' });
  await form.getByLabel('Email').fill('meera@applicant.test');
  await form.getByLabel('Qualifying examination percentage (out of 100)').fill('72');
  await form.getByLabel(/I have read the privacy notice/).check();
  await form.getByRole('button', { name: 'Submit application' }).click();

  const done = page.getByRole('region', { name: 'Application received' });
  await expect(done).toContainText('Your application number is');
  const no = (await done.locator('strong').textContent())!.trim();
  expect(no).toMatch(/-APP-/);

  await done.getByRole('link', { name: 'Check my application status' }).click();
  const status = page.getByRole('region', { name: 'Your application' });
  await expect(status).toContainText(no);
  await expect(status).toContainText('Submitted');
  // The tracking token is taken out of the address bar once read.
  await expect(page).toHaveURL(/\/apply\/status$/);

  // A wrong code reveals nothing.
  await page.getByLabel('Tracking code').fill('not-the-right-token');
  await page.getByRole('button', { name: 'Check status' }).click();
  await expect(page.getByText('No application matches that number and tracking code.')).toBeVisible();
});

test('the office enters an application, verifies, ranks, allots and enrols', async ({ page }) => {
  await asAdmin(page);
  await openCycle(page);

  await page.getByRole('button', { name: 'New application' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('First name').fill('Rohan');
  await d.getByLabel('Last name').fill('Deshmukh');
  await d.getByLabel('Date of birth').fill('2006-01-10');
  await d.getByLabel('Gender').selectOption({ label: 'Male' });
  await d.getByLabel('Category').selectOption({ label: 'OPEN · Open category' });
  await d.getByLabel('Qualifying examination percentage (out of 100)').fill('88');
  await d.getByRole('button', { name: 'Submit application' }).click();
  await expect(d).toBeHidden();

  const apps = page.getByRole('region', { name: 'Applications' });
  for (const name of ['Rohan Deshmukh', 'Meera Kulkarni']) {
    await apps.getByRole('link', { name }).click();
    await confirm(page, 'Verify');
    await expect(page.getByText('Meets the eligibility rules').first()).toBeVisible();
    await page.getByRole('link', { name: CYCLE }).click();
  }

  await confirm(page, 'Close applications');
  await apps.getByRole('button', { name: 'Generate merit list' }).click();
  await expect(page.getByText('Merit list generated: 2 applicants ranked.')).toBeVisible();
  await apps.getByRole('button', { name: 'Allot seats' }).click();
  await expect(page.getByText('Seats allotted: 1 offered, 1 waitlisted.')).toBeVisible();
  await expect(apps.getByRole('row', { name: /Rohan Deshmukh/ })).toContainText('Seat offered');
  await expect(apps.getByRole('row', { name: /Meera Kulkarni/ })).toContainText('Waitlisted');
  await expect(apps.getByRole('row').nth(1)).toContainText('Rohan Deshmukh');

  await apps.getByRole('link', { name: 'Rohan Deshmukh' }).click();
  await confirm(page, 'Record acceptance');
  await page.getByRole('button', { name: 'Enrol as student' }).click();
  const e = page.getByRole('dialog');
  await expect(e.getByLabel('Batch')).toHaveValue(/.+/);
  await e.getByRole('button', { name: 'Enrol', exact: true }).click();
  await expect(e).toBeHidden();
  await expect(page.getByText(/Enrolled with enrolment number/)).toBeVisible();
  await expect(page.getByRole('list').filter({ hasText: 'Offer accepted → Enrolled' })).toBeVisible();

  await page.getByRole('link', { name: 'Open the student record' }).click();
  await expect(page.getByRole('heading', { name: 'Rohan Deshmukh' })).toBeVisible();
  await expect(page.getByRole('article', { name: 'BCOM enrolment' })).toContainText('BCOM-2026');
  await expect(page.getByRole('region', { name: 'Consent' })).toContainText('PN-ADM-2026');
});
