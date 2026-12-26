import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the HR stories. Rohan finishes his BCom: the office marks his enrolment completed and
// converts him to an alumnus. On his phone he records his first job and agrees to be contacted.
// The office publishes a reunion, which tells him; he registers with a guest. He gives to the
// scholarship fund and gets a receipt number, and the alumni report counts all of it.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const EVENT = 'Silver reunion';
const YEAR = String(new Date().getFullYear());

async function asRohan(page: Page) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Alumni', exact: true }).click();
  await expect(page.getByRole('region', { name: 'My alumni record' })).toContainText('Rohan Deshmukh');
}

test('the office completes Rohan’s enrolment and converts him to an alumnus', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Rohan');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('link').click();
  const card = page.getByRole('article', { name: 'BCOM enrolment' });
  // He was admitted; he studies (active) and then completes the programme.
  for (const status of ['Active', 'Completed']) {
    await card.getByRole('button', { name: 'Change status' }).click();
    const s = page.getByRole('dialog');
    await s.getByLabel('New status').selectOption({ label: status });
    await s.getByRole('button', { name: 'Save' }).click();
    await expect(s).toBeHidden();
    await expect(card.getByText(status, { exact: true })).toBeVisible();
  }

  await nav(page).getByRole('link', { name: 'Convert graduates' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('row', { name: 'Rohan Deshmukh' });
  await expect(row).toContainText('Has an account');
  await expect(page.getByLabel('Graduation year')).toHaveValue(YEAR);
  await row.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Convert 1 to alumni' }).click();
  await expect(page.getByText('1 graduate is now alumni. 1 with an account can use the alumni portal')).toBeVisible();
  await expect(page.getByText('No completed enrolments waiting')).toBeVisible();

  await nav(page).getByRole('link', { name: 'Alumni', exact: true }).click();
  const alum = page.getByRole('row', { name: 'Rohan Deshmukh' });
  await expect(alum).toContainText(YEAR);
  await expect(alum).toContainText('No contact');
});

test('Rohan records his first job and agrees to be contacted, on his phone', async ({ page }) => {
  await asRohan(page);
  const details = page.getByRole('region', { name: 'My details' });
  await details.getByLabel('Doing now').selectOption({ label: 'Employed' });
  await details.getByLabel('Organisation or university').fill('Bharat Finance Ltd');
  await details.getByLabel('Designation or course').fill('Management Trainee');
  await details.getByRole('textbox', { name: 'City' }).fill('Pune');
  await details.getByRole('checkbox', { name: /The college may contact me/ }).check();
  await details.getByRole('button', { name: 'Save my details' }).click();
  await expect(page.getByText('Your details are saved.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'My details' }).getByRole('checkbox', { name: /The college may contact me/ })).toBeChecked();
  // The directory opens only to alumni who list themselves.
  await expect(page.getByRole('region', { name: 'Alumni directory' })).toContainText('List yourself in the directory');
});

test('the office publishes a reunion, and Rohan registers with a guest', async ({ page, browser }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Alumni events' }).click();
  await page.getByRole('button', { name: 'New event' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Title').fill(EVENT);
  await d.getByLabel('Venue').fill('College auditorium');
  await d.getByLabel('Places (people in all)').fill('100');
  await d.getByLabel('Guests each alumnus may bring').fill('1');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: EVENT })).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published. 1 alumnus was told.')).toBeVisible();

  const phone = await browser.newPage();
  await asRohan(phone);
  const ev = phone.getByRole('listitem', { name: EVENT });
  await ev.getByLabel('Guests').selectOption('1');
  await ev.getByRole('button', { name: 'Register' }).click();
  await expect(phone.getByText(`You are registered for ${EVENT}.`)).toBeVisible();
  await expect(phone.getByRole('listitem', { name: EVENT })).toContainText('98 places left');
  await phone.close();

  await page.reload();
  const regs = page.getByRole('region', { name: 'Registrations' });
  await expect(regs.getByRole('row', { name: 'Rohan Deshmukh' })).toContainText('Registered');
  await expect(page.getByRole('region', { name: 'Details' })).toContainText('2 people of 100 places');
});

test('Rohan’s gift to the scholarship fund gets a receipt, and the report counts it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Alumni', exact: true }).click();
  await page.getByRole('row', { name: 'Rohan Deshmukh' }).getByRole('link').click();
  await expect(page.getByRole('region', { name: 'Record' })).toContainText('Bharat Finance Ltd');
  await page.getByRole('button', { name: 'Record contribution' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Purpose').fill('Scholarship fund');
  await d.getByLabel('Amount (₹)').fill('10000');
  await d.getByLabel('Mode').fill('UPI');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(new RegExp(`Contribution received\\. Receipt .+-ALU-${YEAR}-\\d{5}\\.`))).toBeVisible();
  await expect(page.getByRole('region', { name: 'Contributions' })).toContainText('₹10,000.00');

  await nav(page).getByRole('link', { name: 'Alumni report' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText('May be contacted1 (100%)');
  await expect(page.getByRole('row', { name: `Class of ${YEAR}` })).toContainText('1');
  await expect(page.getByRole('row', { name: `Received in ${YEAR}` })).toContainText('₹10,000.00');
});

test('the office starts a Pune chapter, Rohan joins it on his phone, and the office sees him in it', async ({ page, browser }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Chapters', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alumni chapters' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New chapter' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Pune chapter');
  await d.getByLabel('City').fill('Pune');
  await d.getByLabel('About the chapter').fill('Meets on the first Saturday of the month');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('row', { name: 'Pune chapter' })).toContainText('Pune');

  const phone = await browser.newPage();
  await asRohan(phone);
  const chapter = phone.getByRole('region', { name: 'Chapters' }).getByRole('listitem', { name: 'Pune chapter' });
  await expect(chapter).toContainText('0 members');
  await chapter.getByRole('button', { name: 'Join' }).click();
  await expect(phone.getByText('You joined the Pune chapter.')).toBeVisible();
  await expect(chapter).toContainText('Member');
  await expect(chapter).toContainText('1 member');
  await phone.close();

  await page.reload();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('row', { name: 'Pune chapter' });
  await expect(row).toContainText('1');
  await row.getByRole('button', { name: 'See members' }).click();
  await expect(page.getByRole('dialog').getByRole('list', { name: 'Members' })).toContainText('Rohan Deshmukh, class of');
});

test('the office enters the trust’s 80G details, and Rohan downloads his donation receipt on his phone', async ({ page, browser }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Contributions', exact: true }).click();
  const box = page.getByRole('region', { name: 'Receipt details' });
  await box.getByLabel('Institution').selectOption({ label: COLLEGE });
  await box.getByLabel('Legal name of the trust or society').fill('Demo Education Trust');
  await box.getByLabel('PAN').fill('AAATD1234F');
  await box.getByLabel('Address').fill('Shivajinagar, Pune 411005');
  await box.getByLabel('80G registration number').fill('AAATD1234FF20214');
  await box.getByLabel('Registration valid from').fill('2021-04-01');
  await box.getByLabel('Registration valid until').fill('2099-03-31');
  await box.getByLabel('Signed by').fill('Treasurer');
  await box.getByRole('button', { name: 'Save receipt details' }).click();
  await expect(box).toContainText('Saved. New downloads of receipts use these details.');
  await expect(page.getByRole('row', { name: 'Rohan Deshmukh: Scholarship fund' }).getByRole('link', { name: 'Download receipt' })).toBeVisible();

  const phone = await browser.newPage();
  await asRohan(phone);
  const gifts = phone.getByRole('region', { name: 'Give back' });
  const dl = phone.waitForEvent('download');
  await gifts.getByRole('link', { name: 'Download receipt' }).first().click();
  const file = readFileSync(await (await dl).path()).toString('latin1');
  expect(file.startsWith('%PDF')).toBe(true);
  for (const s of ['Donation receipt', 'Demo Education Trust', 'AAATD1234FF20214', 'Rohan Deshmukh', 'ten thousand']) expect(file).toContain(s);
  await phone.close();
});
