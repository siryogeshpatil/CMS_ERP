import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Rohan, an alumnus since the alumni stories, offers on his phone to mentor students.
// Tanvi, a BCom student at the same college, asks him for help; he accepts, and each then sees the
// other's email. The office sees that Rohan mentors Tanvi, but not what they wrote.
test.describe.configure({ mode: 'serial' });

const COLLEGE = 'Demo Arts and Commerce College';
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const tanvi = { email: 'tanvi.joshi@student.test', password: 'Tanvi-studies-2026!' };

async function login(page: Page, who: { email: string; password: string }) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function rohanMentoring(page: Page) {
  await login(page, rohan);
  await page.getByRole('link', { name: 'Alumni', exact: true }).click();
  return page.getByRole('region', { name: 'Mentoring' });
}

async function tanviMentoring(page: Page) {
  await login(page, tanvi);
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/mentoring');
  await expect(page.getByRole('heading', { name: 'Mentoring' })).toBeVisible();
}

test('Rohan offers to mentor, Tanvi asks him, and he accepts, all on their phones', async ({ browser }) => {
  const r = await browser.newPage();
  const box = await rohanMentoring(r);
  await box.getByLabel('What you can help with').fill('Careers in accounting and the CA exams');
  await box.getByLabel('About you (optional)').fill('Working at a CA firm in Pune');
  await box.getByLabel('Students at a time').fill('2');
  await box.getByRole('button', { name: 'Offer to mentor' }).click();
  await expect(box).toContainText('Students can now ask you to mentor them.');
  await expect(box).toContainText('Mentoring 0 of 2');

  const t = await browser.newPage();
  await tanviMentoring(t);
  const mentor = t.getByRole('region', { name: 'Alumni mentors' }).getByRole('listitem', { name: 'Rohan Deshmukh' });
  await expect(mentor).toContainText('Careers in accounting and the CA exams');
  await expect(mentor).not.toContainText('@');
  await mentor.getByRole('button', { name: 'Ask to mentor me' }).click();
  await mentor.getByLabel('What would you like help with?').fill('I want to know how to prepare for the CA foundation exam.');
  await mentor.getByRole('checkbox').check();
  await mentor.getByRole('button', { name: 'Send request' }).click();
  await expect(t.getByText('Your request has gone to Rohan Deshmukh.')).toBeVisible();
  const mine = t.getByRole('region', { name: 'My mentors' }).getByRole('listitem', { name: 'Rohan Deshmukh' });
  await expect(mine).toContainText('Waiting for an answer');

  await r.reload();
  const ask = r.getByRole('region', { name: 'Mentoring' }).getByRole('listitem', { name: 'Tanvi Joshi' });
  await expect(ask).toContainText('prepare for the CA foundation exam');
  await expect(ask).not.toContainText(tanvi.email);
  await ask.getByLabel('Reply (optional)').fill('Happy to help. Write to me any time.');
  await ask.getByRole('button', { name: 'Accept' }).click();
  await expect(r.getByText('You are now mentoring Tanvi Joshi.')).toBeVisible();
  await expect(ask).toContainText(tanvi.email);
  await expect(r.getByRole('region', { name: 'Mentoring' })).toContainText('Mentoring 1 of 2');
  await r.close();

  await t.reload();
  await expect(mine).toContainText('Mentoring');
  await expect(mine).toContainText('Happy to help. Write to me any time.');
  await expect(mine.getByRole('link', { name: /@/ })).toBeVisible();
  await t.close();
});

test('the office sees who mentors whom, but not what they wrote', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Mentoring', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alumni mentoring' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByText('1 alumnus is offering to mentor.')).toBeVisible();
  const row = page.getByRole('row', { name: 'Rohan Deshmukh and Tanvi Joshi' });
  await expect(row).toContainText('Mentoring');
  await expect(page.getByRole('table', { name: 'Mentorships' })).not.toContainText('CA foundation');
});
