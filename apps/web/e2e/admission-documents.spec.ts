import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last: the admissions stories made batch BCOM-2026 and the fees stories made fee head TUI.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const CYCLE = 'BCom lateral admissions 2026';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
let statusLink = '';

async function confirm(page: Page, label: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('button', { name: label, exact: true }).click();
  await expect(d).toBeHidden();
}
async function openCycle(page: Page) {
  await nav(page).getByRole('link', { name: 'Admission cycles', exact: true }).click();
  await page.getByRole('link', { name: CYCLE }).click();
  await expect(page.getByRole('heading', { name: CYCLE })).toBeVisible();
}

test('the admin asks for documents and sets an admission fee on a cycle', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Admission cycles', exact: true }).click();
  await page.getByRole('button', { name: 'New cycle' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
  await d.getByLabel('Batch to enrol into').selectOption({ label: 'BCOM-2026 · BCom first year 2026' });
  await d.getByLabel('Code').fill('BCOM-LAT-2026');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill(CYCLE);
  await d.getByLabel('Applications open').fill(day(-1));
  await d.getByLabel('Applications close').fill(day(30));
  await d.getByLabel('Privacy notice version').fill('PN-ADM-2026');
  await d.getByLabel('Accept applications from the public form').check();
  const rulesBox = d.getByLabel('Rules (JSON)');
  await expect(rulesBox).toHaveValue(/qualifying_percentage/);
  const rules = JSON.parse(await rulesBox.inputValue());
  rules.documents = [
    { code: 'marksheet', label: 'HSC marksheet' },
    { code: 'photo', label: 'Photograph', required: false },
  ];
  await rulesBox.fill(JSON.stringify(rules, null, 2));
  await d.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: CYCLE })).toBeVisible();
  const r = page.getByRole('region', { name: 'Rules' });
  await expect(r).toContainText('HSC marksheet');
  await expect(r).toContainText('Photograph, optional');

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const e = page.getByRole('dialog');
  await e.getByLabel('Admission fee (₹)').fill('3000');
  await e.getByLabel('Fee head for the admission fee').selectOption({ label: 'TUI · Tuition fee' });
  await e.getByLabel('Days to pay').fill('10');
  await e.getByRole('button', { name: 'Save' }).click();
  await expect(e).toBeHidden();
  await expect(page.getByText(/admission fee ₹3,000\.00, due 10 days after enrolment/)).toBeVisible();

  await page.getByRole('region', { name: 'Seat matrix' }).getByLabel('Seats: Open (any category, on merit)').fill('1');
  await page.getByRole('button', { name: 'Save seats' }).click();
  await expect(page.getByText('Seat matrix saved.')).toBeVisible();
  await confirm(page, 'Open for applications');
});

test('the applicant uploads a document from the tracking page', async ({ page }) => {
  await page.goto('/apply');
  await page.getByRole('article').filter({ hasText: CYCLE }).getByRole('button', { name: 'Apply' }).click();
  const form = page.getByRole('form', { name: 'Application form' });
  await form.getByLabel('First name').fill('Tanvi');
  await form.getByLabel('Last name').fill('Joshi');
  await form.getByLabel('Date of birth').fill('2006-03-15');
  await form.getByLabel('Gender').selectOption({ label: 'Female' });
  await form.getByLabel('Qualifying examination percentage (out of 100)').fill('81');
  await form.getByLabel(/I have read the privacy notice/).check();
  await form.getByRole('button', { name: 'Submit application' }).click();
  const link = page.getByRole('region', { name: 'Application received' }).getByRole('link', { name: 'Check my application status' });
  statusLink = (await link.getAttribute('href'))!;
  await link.click();

  const docs = page.getByRole('region', { name: 'Documents' });
  await expect(docs.getByRole('listitem', { name: 'HSC marksheet' })).toContainText('Not uploaded yet');
  await expect(page.getByText('Admission fee: ₹3,000.00, payable once you are enrolled.')).toBeVisible();
  await docs.getByLabel('File for HSC marksheet').setInputFiles({ name: 'Tanvi HSC.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(docs.getByRole('listitem', { name: 'HSC marksheet' })).toContainText('Tanvi HSC.pdf');
  await expect(docs.getByRole('listitem', { name: 'HSC marksheet' })).toContainText('Waiting for review');
});

test('the office turns down a document, accepts the new one, verifies and enrols; the fee shows to the applicant', async ({ page }) => {
  await asAdmin(page);
  await openCycle(page);
  await page.getByRole('region', { name: 'Applications' }).getByRole('link', { name: 'Tanvi Joshi' }).click();
  const docs = page.getByRole('region', { name: 'Documents' });
  const mark = docs.getByRole('listitem', { name: 'HSC marksheet' });
  await mark.getByRole('button', { name: 'Turn down' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Reason').fill('The scan is cut off at the bottom');
  await d.getByRole('button', { name: 'Turn down' }).click();
  await expect(d).toBeHidden();
  await expect(mark).toContainText('Reason: The scan is cut off at the bottom');

  // Verifying needs the required documents accepted.
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  d = page.getByRole('dialog');
  await d.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(d.getByText(/Accept these documents before verifying: HSC marksheet/)).toBeVisible();
  await d.getByRole('button', { name: 'Cancel' }).click();

  // The office adds the better scan the applicant brought in.
  await mark.getByLabel('File for HSC marksheet').setInputFiles({ name: 'marksheet.png', mimeType: 'image/png', buffer: PNG });
  await expect(mark).toContainText('added by the office');
  await mark.getByRole('button', { name: 'Accept' }).click();
  await expect(mark).toContainText('Accepted');
  await confirm(page, 'Verify');
  await expect(page.getByText('Meets the eligibility rules').first()).toBeVisible();

  await page.getByRole('link', { name: CYCLE }).click();
  await confirm(page, 'Close applications');
  const apps = page.getByRole('region', { name: 'Applications' });
  await apps.getByRole('button', { name: 'Generate merit list' }).click();
  await expect(page.getByText('Merit list generated: 1 applicants ranked.')).toBeVisible();
  await apps.getByRole('button', { name: 'Allot seats' }).click();
  await expect(page.getByText('Seats allotted: 1 offered, 0 waitlisted.')).toBeVisible();
  await apps.getByRole('link', { name: 'Tanvi Joshi' }).click();
  await confirm(page, 'Record acceptance');
  await page.getByRole('button', { name: 'Enrol as student' }).click();
  const e = page.getByRole('dialog');
  await e.getByRole('button', { name: 'Enrol', exact: true }).click();
  await expect(e).toBeHidden();
  await expect(page.getByText(/Enrolled with enrolment number/)).toBeVisible();

  await page.goto(statusLink);
  await expect(page.getByRole('region', { name: 'Your application' })).toContainText(`Admission fee: ${CYCLE}: ₹3,000.00 due by ${day(10)}`);
  const pub = page.getByRole('region', { name: 'Documents' });
  await expect(pub.getByRole('listitem', { name: 'HSC marksheet' })).toContainText('Accepted');
  await expect(pub.getByRole('button', { name: 'Upload' })).toHaveCount(0);
});

test('the applicant asks for a copy of their data from the tracking page, and downloads it once the office completes it', async ({ page, browser }) => {
  await page.goto(statusLink);
  const privacy = page.getByRole('region', { name: 'Privacy' });
  await expect(privacy).toContainText('Digital Personal Data Protection Act');
  await privacy.getByRole('button', { name: 'Make a privacy request' }).click();
  const form = privacy.getByRole('form', { name: 'Make a privacy request' });
  await form.getByLabel('What do you want?').selectOption({ label: 'Copy of my personal data' });
  await form.getByLabel('Details').fill('Please send me a copy of the data you hold about my application.');
  await form.getByRole('button', { name: 'Send request' }).click();
  await expect(privacy.getByRole('listitem', { name: 'Copy of my personal data' })).toContainText('Open');

  const office = await browser.newPage();
  await asAdmin(office);
  await nav(office).getByRole('link', { name: 'Privacy requests', exact: true }).click();
  await expect(office.getByRole('heading', { name: 'Privacy requests' })).toBeVisible();
  await office.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  const row = office.getByRole('table', { name: 'Privacy requests' }).getByRole('row', { name: /Tanvi Joshi/ }).filter({ hasText: 'Applicant' });
  await row.getByRole('link', { name: 'Copy of my personal data' }).click();
  await expect(office.getByRole('link', { name: 'Open the application' })).toBeVisible();
  const decide = office.getByRole('form', { name: 'Decide' });
  await decide.getByLabel('Reply to the applicant').fill('Your copy is ready to download from the tracking page.');
  await decide.getByRole('button', { name: 'Save decision' }).click();
  await expect(office.getByText('Your copy is ready to download from the tracking page.')).toBeVisible();

  await page.goto(statusLink);
  const item = page.getByRole('region', { name: 'Privacy' }).getByRole('listitem', { name: 'Copy of my personal data' });
  await expect(item).toContainText('Your copy is ready to download from the tracking page.');
  const file = page.waitForEvent('download');
  await item.getByRole('link', { name: 'Download my data' }).click();
  const copy = JSON.parse(readFileSync(await (await file).path(), 'utf8'));
  expect(copy.application).toMatchObject({ firstName: 'Tanvi', lastName: 'Joshi' });
});

test('the applicant raises a grievance from the tracking page, and accepts the outcome once the office resolves it', async ({ page, browser }) => {
  const SUBJECT = 'Merit rank looks wrong';
  await page.goto(statusLink);
  const box = page.getByRole('region', { name: 'Grievances' });
  await box.getByRole('button', { name: 'Raise a grievance' }).click();
  const form = box.getByRole('form', { name: 'Raise a grievance' });
  await form.getByLabel('Category').selectOption({ label: 'Academic' });
  await form.getByLabel('Subject').fill(SUBJECT);
  await form.getByLabel('What happened').fill('My percentage is 81 but my rank is below applicants with lower marks.');
  await form.getByRole('button', { name: 'Submit' }).click();
  await expect(box.getByRole('heading', { name: SUBJECT })).toBeVisible();
  await box.getByLabel('Add a file').setInputFiles({ name: 'Merit list.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(box.getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Merit list.pdf' })).toBeVisible();

  const office = await browser.newPage();
  await asAdmin(office);
  await nav(office).getByRole('link', { name: 'Grievances', exact: true }).click();
  const item = office.getByRole('listitem', { name: SUBJECT });
  await expect(item).toContainText('Tanvi Joshi (applicant');
  await item.getByRole('link').click();
  const dl = office.waitForEvent('download');
  await office.getByRole('region', { name: 'Details' }).getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Merit list.pdf' }).click();
  expect(readFileSync(await (await dl).path()).equals(PDF)).toBe(true);
  await office.getByRole('button', { name: 'Resolve' }).click();
  await office.getByRole('dialog').getByLabel(/Action taken/).fill('The rank was rechecked: ties are broken by date of birth, as the rules say.');
  await office.getByRole('dialog').getByRole('button', { name: 'Resolve' }).click();
  await expect(office.getByRole('region', { name: 'Details' })).toContainText('Resolved');

  await page.goto(statusLink);
  const again = page.getByRole('region', { name: 'Grievances' });
  await again.getByRole('listitem', { name: SUBJECT }).getByRole('link').click();
  await expect(again.getByRole('region', { name: 'Action taken' })).toContainText('ties are broken by date of birth');
  await again.getByRole('button', { name: 'Accept and close' }).click();
  await again.getByRole('button', { name: 'Close grievance' }).click();
  await expect(again.getByRole('region', { name: 'Grievance' })).toContainText('Closed');
});
