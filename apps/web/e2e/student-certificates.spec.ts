import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the document reminder stories. The college writes a character certificate, issues one from Tanvi's record with a
// remark on her conduct, and Tanvi downloads it from Certificates on her phone.
test.describe.configure({ mode: 'serial' });

const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const TITLE = 'Character certificate';

test('the office issues a character certificate and Tanvi downloads it on her phone', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Certificate templates' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Add certificate template' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('character');
  await d.getByLabel('Title').fill(TITLE);
  await d.getByLabel('Text').fill('This is to certify that {{name}} (enrolment no. {{enrolment_no}}) is a student of {{institution}} in {{programme}}.\n\nConduct: {{remarks}}');
  await d.getByLabel('Signed by').fill('Principal');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('list', { name: 'Certificate templates' }).getByRole('listitem', { name: TITLE })).toContainText('Signed by Principal');

  await nav(page).getByRole('link', { name: 'Students', exact: true }).click();
  await page.getByLabel('Search by name or student number').fill('Tanvi');
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Tanvi Joshi/ }).getByRole('link').click();
  const certs = page.getByRole('region', { name: 'Certificates' });
  await expect(certs).toContainText('No certificates issued yet.');
  await certs.getByRole('button', { name: 'Issue certificate' }).click();
  const issue = page.getByRole('dialog');
  await issue.getByLabel('Certificate').selectOption({ label: TITLE });
  await issue.getByLabel('Remarks').fill('Good');
  await issue.getByRole('button', { name: 'Issue' }).click();
  await expect(issue).toBeHidden();
  const row = certs.getByRole('listitem', { name: TITLE });
  await expect(row).toContainText(/\/CRT\/\d{4}\/00001/);
  const office = page.waitForEvent('download');
  await row.getByRole('link', { name: 'Download' }).click();
  expect(readFileSync(await (await office).path()).toString('latin1')).toContain('Conduct: Good');

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto('/login');
  await phone.getByLabel('Email').fill(tanvi.email);
  await phone.getByLabel('Password').fill(tanvi.password);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone).toHaveURL(/\/portal/);
  await phone.goto('/portal/notifications');
  await expect(phone.getByRole('listitem', { name: `Certificate issued: ${TITLE}` })).toBeVisible();
  await phone.goto('/portal');
  await phone.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Certificates' }).click();
  const mine = phone.getByRole('region', { name: 'Certificates' }).getByRole('listitem', { name: TITLE });
  const dl = phone.waitForEvent('download');
  await mine.getByRole('link', { name: 'Download' }).click();
  const text = readFileSync(await (await dl).path()).toString('latin1');
  expect(text.startsWith('%PDF')).toBe(true);
  expect(text).toContain('Tanvi');
});
