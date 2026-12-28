import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the placement stories. HR sets up casual leave and a staff profile for Faculty One
// with a verified PhD. Faculty One adds a paper and applies for a day's leave; the admin approves
// it and verifies the paper. An appraisal cycle runs: self-appraisal, review, acknowledgement.
// The HR report and the workload page then count Faculty One.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const iso = (d: Date) => d.toISOString().slice(0, 10);
// A Wednesday at least two days away.
const leaveDay = (() => {
  let d = new Date(Date.now() + 2 * 86400000);
  while (d.getUTCDay() !== 3) d = new Date(d.getTime() + 86400000);
  return iso(d);
})();

test('HR sets up casual leave and a staff profile with a verified PhD', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Leave types and rules' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const rules = page.getByRole('form', { name: 'Leave year and weekly off' });
  await expect(rules.getByRole('checkbox', { name: 'Sunday' })).toBeChecked();
  await rules.getByLabel('Leave year starts in').selectOption({ label: 'January' });
  await rules.getByRole('button', { name: 'Save' }).click();
  await expect(rules).toContainText('Saved');
  await page.getByRole('button', { name: 'New leave type' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('CL');
  await d.getByLabel('Name').fill('Casual leave');
  await d.getByLabel('Days a year').fill('8');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: 'Casual leave' })).toContainText('8');

  await nav(page).getByRole('link', { name: 'Staff', exact: true }).click();
  await page.getByRole('button', { name: 'New staff profile' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Email of their user account').fill(faculty.email);
  await d.getByLabel('Employee code').fill('FAC-01');
  await d.getByLabel('Designation').fill('Assistant Professor');
  await d.getByLabel('Joined on').fill('2020-06-15');
  await d.getByLabel('Teaching hours a week').fill('16');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Faculty One' })).toBeVisible();

  const quals = page.getByRole('region', { name: 'Qualifications' });
  await quals.getByRole('button', { name: 'Add' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Level').selectOption({ label: 'Doctorate' });
  await d.getByLabel('Degree or test').fill('PhD');
  await d.getByLabel('Subject').fill('Commerce');
  await d.getByLabel('University or body').fill('Savitribai Phule Pune University');
  await d.getByLabel('Year').fill('2019');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(quals.getByRole('listitem', { name: 'PhD (Commerce)' })).toContainText('Verified');
});

test('Faculty One adds a paper and applies for a day of casual leave', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  await expect(page.getByRole('region', { name: 'Profile' })).toContainText('Assistant Professor');
  await expect(page.getByRole('row', { name: 'Casual leave' })).toContainText('8');

  const research = page.getByRole('region', { name: 'Research and publications' });
  await research.getByRole('button', { name: 'Add' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Title').fill('Digital payments in rural Maharashtra');
  await d.getByLabel('Journal, conference or publisher').fill('Indian Journal of Commerce');
  await d.getByLabel('Year').fill('2026');
  await d.getByRole('checkbox', { name: 'UGC-CARE' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved. HR will verify it.')).toBeVisible();
  await expect(research.getByRole('listitem', { name: 'Digital payments in rural Maharashtra' })).toContainText('Not verified');

  await page.getByRole('button', { name: 'Apply for leave' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Leave type').selectOption({ label: 'Casual leave (8 left)' });
  await d.getByLabel('From').fill(leaveDay);
  await d.getByLabel('Reason').fill('Bank work');
  await d.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Applied for 1 day of Casual leave.')).toBeVisible();
  await expect(page.getByRole('listitem', { name: `Casual leave ${leaveDay}` })).toContainText('Pending');
});

test('the admin approves the leave and verifies the paper', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Leave requests' }).click();
  const row = page.getByRole('row', { name: 'Faculty One Casual leave' });
  await expect(row).toContainText('7 left after this');
  await row.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved. Faculty One has been told.')).toBeVisible();

  await nav(page).getByRole('link', { name: 'Staff', exact: true }).click();
  await page.getByRole('link', { name: 'Faculty One' }).click();
  const research = page.getByRole('region', { name: 'Research and publications' });
  const paper = research.getByRole('listitem', { name: 'Digital payments in rural Maharashtra' });
  await paper.getByRole('button', { name: 'Verify' }).click();
  await expect(paper).toContainText('Verified');
  await expect(page.getByRole('region', { name: 'Leave' })).toContainText('Approved');
});

test('an appraisal cycle opens and Faculty One appraises themselves', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Appraisals' }).click();
  await page.getByRole('button', { name: 'New cycle' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Title').fill('Annual appraisal 2026');
  await d.getByLabel('Period from').fill('2026-01-01');
  await d.getByLabel('Period to').fill('2026-12-31');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Annual appraisal 2026' })).toBeVisible();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('row', { name: 'Faculty One' })).toContainText('Not started');

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  const card = page.getByRole('region', { name: 'Appraisal Annual appraisal 2026' });
  await expect(card).toContainText('1 research entries (1 indexed)');
  await card.getByLabel('Teaching and learning (self)').fill('34');
  await card.getByLabel('Research and publications (self)').fill('20');
  await card.getByLabel('Service to the institution (self)').fill('25');
  await card.getByLabel('What you did in this period').fill('Taught Financial Accounting and Business Law; published one paper.');
  await card.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText('Self-appraisal submitted.')).toBeVisible();
  await expect(card).toContainText('Submitted');
  await expect(page.getByRole('listitem', { name: `Casual leave ${leaveDay}` })).toContainText('Approved');
});

test('the admin reviews the appraisal and Faculty One acknowledges it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Appraisals' }).click();
  await page.getByRole('link', { name: 'Annual appraisal 2026' }).click();
  const row = page.getByRole('row', { name: 'Faculty One' });
  await expect(row).toContainText('79');
  await row.getByRole('button', { name: 'Review' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Teaching and learning (review)').fill('32');
  await d.getByLabel('Research and publications (review)').fill('20');
  await d.getByLabel('Service to the institution (review)').fill('24');
  await d.getByLabel('Review *').fill('Good teaching; aim for one more indexed paper.');
  await d.getByRole('button', { name: 'Save review' }).click();
  await expect(page.getByText('Review saved. Faculty One has been told.')).toBeVisible();
  await expect(row).toContainText('Reviewed');
  await expect(row).toContainText('76');

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  const card = page.getByRole('region', { name: 'Appraisal Annual appraisal 2026' });
  await expect(card).toContainText('Good teaching; aim for one more indexed paper.');
  await card.getByLabel('Your comment (optional)').fill('Thank you, will do.');
  await card.getByRole('button', { name: 'Acknowledge review' }).click();
  await expect(page.getByText('Review acknowledged.')).toBeVisible();
  await expect(card).toContainText('Acknowledged');
});

test('the HR report and the workload page count Faculty One', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'HR report' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const teaching = page.getByRole('region', { name: 'Teaching staff' });
  await expect(teaching).toContainText('Teaching staff1');
  await expect(teaching).toContainText('With a doctorate1');
  await expect(page.getByRole('region', { name: 'Research' })).toContainText('Journal article');
  await nav(page).getByRole('link', { name: 'Teaching workload' }).click();
  // The HR report has an Institution picker too; wait for the new page before choosing.
  await expect(page.getByRole('heading', { name: 'Teaching workload' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByRole('row', { name: 'Faculty One' })).toContainText('Assistant Professor');
});

test('HR writes Faculty One’s service book and Faculty One downloads it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Staff', exact: true }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('link', { name: 'Faculty One' }).click();
  await page.getByRole('link', { name: 'Service book' }).click();
  await expect(page.getByRole('heading', { name: 'Service book: Faculty One' })).toBeVisible();
  const entries = page.getByRole('region', { name: 'Service entries' });
  await expect(entries.getByRole('row', { name: 'Joined 2020-06-15' })).toContainText('Joined as Assistant Professor');
  await expect(page.getByRole('region', { name: 'Qualifications and leave' })).toContainText('PhD (Commerce)');

  await page.getByRole('button', { name: 'Add an entry' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Kind').selectOption('confirmation');
  await d.getByLabel('With effect from').fill('2022-06-15');
  await d.getByLabel('Order number').fill('EST/CONF/2022/12');
  await d.getByLabel('Particulars').fill('Confirmed as Assistant Professor after probation');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const row = entries.getByRole('row', { name: 'Confirmation 2022-06-15' });
  await expect(row).toContainText('Not attested');
  // The person who wrote the entry cannot attest it.
  await expect(row).toContainText('Someone else attests');
  await expect(row.getByRole('button', { name: 'Attest' })).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'My service book' }).click();
  expect(readFileSync(await (await download).path(), 'latin1')).toContain('%PDF');
});
