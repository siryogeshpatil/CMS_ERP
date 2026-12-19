import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the import stories. Rohan Deshmukh is an alumnus who still has portal access to his
// BCOM-2026 enrolment; the college has no privacy contact yet.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';

const local = (hoursFromNow: number) => {
  const d = new Date(Date.now() + hoursFromNow * 3600000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy' })).toBeVisible();
}

test('the office names its privacy contact', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Privacy contact', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const form = page.getByRole('form', { name: 'Privacy contact' });
  await expect(form.getByText('Not set up yet')).toBeVisible();
  await form.getByLabel('Privacy officer or grievance officer').fill('Dr. Kavita Joshi');
  await form.getByLabel('Email').fill('privacy@demo-college.test');
  await form.getByLabel('Days to respond').fill('15');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByText('Saved.')).toBeVisible();
});

test('Rohan asks for a copy of his personal data on his phone', async ({ page }) => {
  await asRohan(page);
  await expect(page.getByRole('region', { name: 'Privacy contact' })).toContainText('Dr. Kavita Joshi');
  await expect(page.getByRole('region', { name: 'Privacy contact' })).toContainText('within 15 days');
  await page.getByRole('button', { name: 'Make a request' }).click();
  const form = page.getByRole('form', { name: 'Make a request' });
  await form.getByLabel('What do you want?').selectOption('access');
  await form.getByLabel('Details').fill('Please send me a copy of the personal data you hold about me.');
  await form.getByRole('button', { name: 'Send request' }).click();
  const item = page.getByRole('region', { name: 'My requests' }).getByRole('listitem', { name: 'Copy of my personal data' });
  await expect(item).toContainText('Open');
  await expect(item).toContainText('reply due by');
});

test('the office checks the copy and completes the request', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Privacy requests', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('table', { name: 'Privacy requests' }).getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(row).toContainText('Open');
  await row.getByRole('link', { name: 'Copy of my personal data' }).click();
  await page.getByRole('button', { name: 'Preview the copy' }).click();
  await expect(page.getByRole('region', { name: 'Copy of personal data' })).toContainText('"lastName": "Deshmukh"');
  const form = page.getByRole('form', { name: 'Decide' });
  await form.getByLabel('Reply to the student').fill('Your copy is ready. Download it from the Privacy page of the portal.');
  await form.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.getByRole('region', { name: 'Decision' })).toContainText('Your copy is ready.');
  await expect(page.getByRole('form', { name: 'Decide' })).toHaveCount(0);
});

test('Rohan downloads his data', async ({ page }) => {
  await asRohan(page);
  const item = page.getByRole('region', { name: 'My requests' }).getByRole('listitem', { name: 'Copy of my personal data' });
  await expect(item).toContainText('Completed');
  const download = page.waitForEvent('download');
  await item.getByRole('link', { name: 'Download my data' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('my-personal-data.json');
  const data = JSON.parse(readFileSync(await file.path(), 'utf8'));
  expect(data.profile.firstName).toBe('Rohan');
  expect(data.enrolments[0].batch).toBe('BCOM-2026');
});

test('the office records a breach, sees the Board deadline has passed, and closes it once told', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Data breaches', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Record a breach' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Title').fill('Attendance sheet left on a shared printer');
  await d.getByLabel('What happened').fill('A printed attendance list with mobile numbers was left on the staff room printer.');
  await d.getByLabel('Found at').fill(local(-96));
  await d.getByLabel('Data involved').fill('names, mobile numbers');
  await d.getByLabel('People affected').fill('58');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const row = page.getByRole('table', { name: 'Breaches' }).getByRole('row', { name: /shared printer/ });
  await expect(row).toContainText('Overdue since');
  await row.getByRole('button', { name: 'Update Attendance sheet left on a shared printer' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Status').selectOption('closed');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d.getByText('Before closing, record when the Data Protection Board was told')).toBeVisible();
  await d.getByLabel('Board told at').fill(local(-1));
  await d.getByLabel('Actions taken').fill('Collected the sheet, told the students, and moved printing to a locked printer.');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(row).toContainText('Closed');
  await expect(row.getByRole('button', { name: /Update/ })).toHaveCount(0);
});
