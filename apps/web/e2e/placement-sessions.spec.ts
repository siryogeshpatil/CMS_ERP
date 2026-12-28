import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. The placement office schedules mock-interview training for BCOM-2026 with a few places
// and publishes it. Tanvi, a BCom student, sees it in Placements on her phone and registers; the
// office sees her on the list.
test.describe.configure({ mode: 'serial' });

const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'Mock interview practice';
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('the office schedules training, Tanvi registers on her phone, and the office sees her registered', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Talks and training' }).click();
  await page.getByRole('button', { name: 'New session' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Kind').selectOption({ label: 'Training' });
  await expect(d.getByLabel('Company')).toHaveCount(0);
  await d.getByLabel('Title').fill(TITLE);
  await d.getByLabel('About it').fill('Practice interviews with the placement cell. Bring your resume.');
  await d.getByLabel('Venue').fill('Room 12');
  await d.getByLabel('Places').fill('5');
  await d.getByRole('checkbox', { name: 'BCOM-2026' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('row', { name: TITLE });
  await expect(row).toContainText('Draft');
  await row.getByRole('button', { name: TITLE }).click();
  let detail = page.getByRole('dialog');
  await detail.getByRole('button', { name: 'Publish' }).click();
  await expect(detail).toContainText('Published. The students of its batches have been told.');
  await expect(detail).toContainText('No one has registered yet.');
  await detail.getByRole('button', { name: 'Close' }).click();

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(tanvi.email);
  await phone.getByLabel('Password').fill(tanvi.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto('/portal/placements');
  const item = phone.getByRole('region', { name: 'Talks and training' }).getByRole('article', { name: TITLE });
  await expect(item).toContainText('Room 12');
  await expect(item).toContainText('5 places left');
  await item.getByRole('button', { name: 'Register' }).click();
  await expect(phone.getByText(`You are registered for ${TITLE}.`)).toBeVisible();
  await expect(item).toContainText('Registered');
  await expect(item).toContainText('4 places left');

  await page.reload();
  await expect(page.getByRole('row', { name: TITLE })).toContainText('1 of 5');
  await page.getByRole('row', { name: TITLE }).getByRole('button', { name: TITLE }).click();
  detail = page.getByRole('dialog');
  await expect(detail.getByRole('region', { name: 'Registrations' })).toContainText('Tanvi Joshi');
  await expect(detail).toContainText('Attendance can be marked once the session starts.');
});

test('a drive needing a training session attended tells the office why Tanvi cannot apply yet', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Drives', exact: true }).click();
  await page.getByRole('button', { name: 'New drive' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Employer').selectOption({ label: 'Kisan Agro Foods' });
  await d.getByLabel('Title').fill('Accounts trainee 2027');
  await d.getByLabel('Selection rounds').fill('Interview');
  await d.getByLabel('Talks and training attended').fill('1');
  // Only training counts for this drive; pre-placement talks do not.
  await d.getByLabel('Sessions that count').selectOption({ label: 'Only training' });
  await d.getByRole('checkbox', { name: 'BCOM-2026' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Accounts trainee 2027' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Drive details' })).toContainText('1 training session attended');
  const elig = page.getByRole('region', { name: 'Eligibility' });
  await elig.getByRole('button', { name: 'Check eligibility' }).click();
  await expect(elig).toContainText('Tanvi Joshi');
  await expect(elig).toContainText('Needs 1 training session attended; you have attended 0');
});
