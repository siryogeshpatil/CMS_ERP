import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the library stories. The placement office sets a one-offer rule, adds an employer and
// publishes a drive for BCOM-2026. Rohan applies on his phone, consenting to share his details; the
// office records both rounds, makes him an offer, and he accepts it. The report counts him placed.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const DRIVE = 'Management Trainee 2027';

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Placements', exact: true }).click();
}

async function openDrive(page: Page) {
  await nav(page).getByRole('link', { name: 'Drives', exact: true }).click();
  await page.getByRole('link', { name: DRIVE }).click();
  await expect(page.getByRole('heading', { name: DRIVE })).toBeVisible();
}

test('the placement office sets the rules, adds an employer and publishes a drive', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Placement settings' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const rules = page.getByRole('form', { name: 'Placement rules' });
  await rules.getByLabel('Most placement offers a student may accept').fill('1');
  await rules.getByRole('button', { name: 'Save' }).click();
  await expect(rules).toContainText('Saved');

  await nav(page).getByRole('link', { name: 'Employers', exact: true }).click();
  await page.getByRole('button', { name: 'New employer' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Name').fill('Kisan Agro Foods');
  await d.getByLabel('Sector').fill('Food processing');
  await d.getByLabel('Contact person').fill('Meera Joshi');
  await d.getByLabel('Contact email').fill('hr@kisanagro.test');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: 'Kisan Agro Foods' })).toContainText('Meera Joshi');

  await nav(page).getByRole('link', { name: 'Drives', exact: true }).click();
  await page.getByRole('button', { name: 'New drive' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Employer').selectOption({ label: 'Kisan Agro Foods' });
  await d.getByLabel('Title').fill(DRIVE);
  await d.getByLabel('Location').fill('Nashik');
  await d.getByLabel('CTC from (₹ a year)').fill('350000');
  await d.getByLabel('CTC up to (₹ a year)').fill('450000');
  await d.getByLabel('Selection rounds').fill('Group discussion\nInterview');
  await d.getByRole('checkbox', { name: 'BCOM-2026' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: DRIVE })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Drive details' })).toContainText('Draft');
  await expect(page.getByRole('region', { name: 'Drive details' })).toContainText('No minimum rules');

  const elig = page.getByRole('region', { name: 'Eligibility' });
  await elig.getByRole('button', { name: 'Check eligibility' }).click();
  await expect(elig).toContainText(/Rohan Deshmukh.*eligible/);

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/Published\. \d+ eligible students? (was|were) told\./)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Drive details' })).toContainText('Open');
});

test('Rohan adds his resume on his phone', async ({ page }) => {
  await asRohan(page);
  const box = page.getByRole('region', { name: 'My resumes' });
  await box.getByLabel('Name for this resume').fill('Agri roles');
  await box.getByLabel('Resume file').setInputFiles({ name: 'Rohan Deshmukh resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n') });
  await box.getByRole('button', { name: 'Add resume' }).click();
  await expect(box).toContainText('Resume added.');
  await expect(box.getByRole('listitem', { name: 'Agri roles' })).toContainText('Rohan Deshmukh resume.pdf');
});

test('Rohan applies on his phone after agreeing to share his details', async ({ page }) => {
  await asRohan(page);
  await expect(page.getByRole('region', { name: 'My record' })).toContainText('CGPA');
  const drive = page.getByRole('article', { name: DRIVE });
  await expect(drive).toContainText('Kisan Agro Foods');
  await expect(drive).toContainText('Group discussion → Interview');
  const apply = drive.getByRole('button', { name: 'Apply' });
  await expect(apply).toBeDisabled();
  await drive.getByLabel(`Resume for ${DRIVE}`).selectOption({ label: 'Agri roles' });
  await expect(drive).toContainText('and my resume with');
  await drive.getByRole('checkbox').check();
  await apply.click();
  await expect(page.getByText(`Applied to ${DRIVE}.`)).toBeVisible();
  await expect(drive).toContainText('Applied');
  await expect(drive.getByRole('button', { name: 'Withdraw' })).toBeVisible();
  await expect(drive.getByLabel(`Resume for ${DRIVE}`)).toHaveValue(/.+/);
});

// Three days ahead at 10:30, as the browser's own clock reads it.
const slotAt = (() => {
  const d = new Date(Date.now() + 3 * 86400000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:30`;
})();

test('the office sets a group discussion slot and books Rohan into it', async ({ page }) => {
  await asAdmin(page);
  await openDrive(page);
  const slots = page.getByRole('region', { name: 'Interview slots' });
  await expect(slots).toContainText('No interview slots yet.');
  const form = slots.getByRole('form', { name: 'New interview slot' });
  await form.getByLabel('Round').selectOption({ label: '1. Group discussion' });
  await form.getByLabel('Starts at').fill(slotAt);
  await form.getByLabel('Minutes').fill('45');
  await form.getByLabel('Venue').fill('Seminar hall, first floor');
  await form.getByLabel('Students in this slot').fill('10');
  await form.getByLabel('Note for students').fill('Bring your college ID card');
  await form.getByRole('button', { name: 'Add slot' }).click();
  const slot = slots.getByRole('listitem').filter({ hasText: 'Seminar hall, first floor' }).first();
  await expect(slot).toContainText('0 of 10 booked');
  const who = slot.getByRole('combobox');
  await who.selectOption((await who.locator('option', { hasText: 'Rohan Deshmukh' }).getAttribute('value'))!);
  await slot.getByRole('button', { name: 'Book' }).click();
  await expect(slot).toContainText('1 of 10 booked');
  await expect(slot.getByRole('list', { name: 'Booked' })).toContainText('Rohan Deshmukh');
});

test('Rohan sees when and where his group discussion is', async ({ page }) => {
  await asRohan(page);
  const drive = page.getByRole('article', { name: DRIVE });
  const mine = drive.getByRole('list', { name: 'Your interviews' });
  await expect(mine).toContainText('Group discussion:');
  await expect(mine).toContainText('at Seminar hall, first floor, 45 minutes');
  await expect(mine).toContainText('Bring your college ID card');
});

test('the office records both rounds and makes Rohan an offer', async ({ page }) => {
  await asAdmin(page);
  await openDrive(page);
  await expect(page.getByRole('row', { name: 'Rohan Deshmukh' })).toContainText('Applied');
  const dl = page.waitForEvent('download');
  await page.getByRole('row', { name: 'Rohan Deshmukh' }).getByRole('link', { name: 'Resume (Agri roles)' }).click();
  expect((await dl).suggestedFilename()).toBe('Rohan Deshmukh resume.pdf');
  await page.getByRole('button', { name: 'Close applications' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close applications' }).click();
  await expect(page.getByRole('region', { name: 'Drive details' })).toContainText('Applications closed');
  await expect(page.getByRole('link', { name: 'Download for the employer (CSV)' })).toHaveAttribute('href', /applicants\.csv$/);

  const form = page.getByRole('form', { name: 'Round results' });
  await expect(form.getByLabel('Round')).toHaveValue('1');
  await form.getByLabel('Result for Rohan Deshmukh').selectOption('cleared');
  await form.getByRole('button', { name: 'Save results' }).click();
  await expect(page.getByRole('row', { name: 'Rohan Deshmukh' })).toContainText('Cleared Group discussion');
  await expect(form.getByLabel('Round')).toHaveValue('2');
  await form.getByLabel('Result for Rohan Deshmukh').selectOption('cleared');
  await form.getByRole('button', { name: 'Save results' }).click();
  const row = page.getByRole('row', { name: 'Rohan Deshmukh' });
  await expect(row).toContainText('Selected');

  await row.getByRole('button', { name: 'Make offer' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('CTC (₹ a year)').fill('400000');
  await d.getByLabel('Joining date').fill('2027-07-01');
  await d.getByRole('button', { name: 'Make offer' }).click();
  await expect(row).toContainText('Offered');
  await expect(row).toContainText('₹4,00,000');
  await row.getByLabel('Offer letter for Rohan Deshmukh').setInputFiles({ name: 'Kisan Agro offer.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n') });
  await expect(row.getByRole('link', { name: 'Offer letter' })).toBeVisible();
  await expect(row).toContainText('Replace offer letter');
});

test('Rohan accepts the offer', async ({ page }) => {
  await asRohan(page);
  const drive = page.getByRole('article', { name: DRIVE });
  await expect(drive).toContainText('Selected');
  await expect(drive).toContainText('Group discussion: Cleared');
  const dl = page.waitForEvent('download');
  await drive.getByRole('link', { name: 'Download offer letter' }).click();
  expect((await dl).suggestedFilename()).toBe('Kisan Agro offer.pdf');
  await drive.getByRole('button', { name: 'Accept offer' }).click();
  await expect(page.getByText('Offer accepted. Congratulations!')).toBeVisible();
  await expect(drive.getByLabel('Offer')).toContainText('Accepted');
});

test('the drive is completed and the report counts Rohan placed', async ({ page }) => {
  await asAdmin(page);
  await openDrive(page);
  await expect(page.getByRole('row', { name: 'Rohan Deshmukh' })).toContainText('Accepted');
  await page.getByRole('button', { name: 'Mark completed' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark completed' }).click();
  await expect(page.getByRole('region', { name: 'Drive details' })).toContainText('Completed');

  await nav(page).getByRole('link', { name: 'Placement report' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByRole('row', { name: 'BCOM-2026' })).toContainText('₹4,00,000');
  await expect(page.getByRole('row', { name: 'Kisan Agro Foods' })).toContainText('₹4,00,000');
  await expect(page.getByRole('region', { name: 'Summary' })).toContainText('Highest CTC₹4,00,000');
});
