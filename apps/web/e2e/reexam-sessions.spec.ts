import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. Rohan is registered in "Re-exam, June 2027" to improve COM101 (no fee was charged
// then). The office sets an exam session for the round with the COM101 paper: only registered
// students get hall tickets, and Rohan sees the re-exam paper on his phone.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const SESSION = 'Re-exam, June 2027 papers';
const DAY = new Date(Date.now() + 20 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const choose = async (select: Locator, text: string) => {
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value');
  await select.selectOption(value!);
};

test('the office sets an exam session for the re-exam round and makes hall tickets for registered students', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Exam sessions' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New exam session' }).click();
  let d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill(SESSION);
  await d.getByRole('textbox', { name: 'Code *', exact: true }).fill('RE-JUN27');
  await choose(d.getByLabel('Term'), 'Teaching term');
  await d.getByLabel('Re-exam round').selectOption({ label: 'Re-exam, June 2027' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const item = page.getByRole('listitem', { name: SESSION });
  await expect(item).toContainText('re-exams: Re-exam, June 2027');
  await item.getByRole('link', { name: SESSION }).click();
  await expect(page.getByText(/re-exams: Re-exam, June 2027, for registered students/)).toBeVisible();

  await page.getByRole('button', { name: 'Add paper' }).click();
  d = page.getByRole('dialog');
  await choose(d.getByLabel('Subject'), 'COM101');
  await d.getByLabel('BCOM-2026').check();
  await d.getByLabel('Date').fill(DAY);
  await d.getByLabel('Starts').fill('14:00');
  await d.getByLabel('Ends').fill('17:00');
  await d.getByRole('button', { name: 'Add paper' }).click();
  await expect(d).toBeHidden();

  await page.getByRole('button', { name: 'Make hall tickets' }).click();
  await expect(page.getByText(/Hall tickets: \d+ made/)).toBeVisible();
  const tickets = page.getByRole('table', { name: 'Hall tickets' });
  await expect(tickets.getByRole('row', { name: /Rohan Deshmukh/ })).toContainText('RE-JUN27-');
  await expect(tickets.getByRole('row', { name: /Rohan Deshmukh/ })).toContainText('Issued');
  await page.getByRole('button', { name: 'Publish to students' }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
});

test('Rohan sees his re-exam paper on his phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/hall-tickets');
  const s = page.getByRole('region', { name: SESSION });
  await expect(s).toContainText('Issued');
  await expect(s).toContainText('COM101');
  await expect(s).toContainText('14:00');
});
