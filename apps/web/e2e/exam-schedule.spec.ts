import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the assignment stories: Rohan Deshmukh (BCOM-2026) has portal access again and attended the
// COM101 lecture in the teaching term. The office schedules the end-semester COM101 paper, makes
// hall tickets, seats the class in Room 101, puts Faculty One on duty and publishes; Rohan finds
// his seat and downloads his hall ticket on a phone, and Faculty One sees the duty.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const SESSION = 'December 2026 end-semester';
const EXAM_DAY = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
const choose = async (select: Locator, text: string) => {
  const value = await select.locator('option', { hasText: text }).first().getAttribute('value');
  await select.selectOption(value!);
};

test('the office schedules a paper, makes hall tickets, seats the class and puts a teacher on duty', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Exam sessions' }).click();
  await expect(page.getByRole('heading', { name: 'Exam sessions' })).toBeVisible();
  const inst = page.getByLabel('Institution');
  if (await inst.count()) await inst.selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New exam session' }).click();
  let d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill(SESSION);
  await d.getByRole('textbox', { name: 'Code *', exact: true }).fill('DEC26');
  await choose(d.getByLabel('Term'), 'Teaching term');
  await d.getByLabel('Instructions on the hall ticket').fill('Report 30 minutes early with your college identity card.');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await page.getByRole('listitem', { name: SESSION }).getByRole('link', { name: SESSION }).click();
  await expect(page.getByRole('heading', { name: SESSION })).toBeVisible();

  await page.getByRole('button', { name: 'Add paper' }).click();
  d = page.getByRole('dialog');
  await choose(d.getByLabel('Subject'), 'COM101');
  await d.getByLabel('BCOM-2026').check();
  await d.getByLabel('Date').fill(EXAM_DAY);
  await d.getByLabel('Starts').fill('10:00');
  await d.getByLabel('Ends').fill('13:00');
  await d.getByRole('button', { name: 'Add paper' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('table', { name: 'Papers' })).toContainText('10:00 to 13:00');

  const rooms = page.getByRole('region', { name: 'Rooms' });
  await rooms.getByLabel('101 Room 101').check();
  await rooms.getByLabel('Seats in 101').fill('30');
  await rooms.getByRole('button', { name: 'Save rooms' }).click();
  await expect(rooms).toContainText('1 rooms, 30 seats per sitting.');

  // Publishing needs hall tickets first.
  await page.getByRole('button', { name: 'Publish to students' }).click();
  await expect(page.getByText('Make the hall tickets before publishing')).toBeVisible();
  await page.getByRole('button', { name: 'Make hall tickets' }).click();
  await expect(page.getByText(/Hall tickets: \d+ made/)).toBeVisible();
  const ticket = page.getByRole('table', { name: 'Hall tickets' }).getByRole('row', { name: /Rohan Deshmukh/ });
  await expect(ticket).toContainText('Issued');
  await expect(ticket).toContainText('DEC26-');

  await page.getByRole('button', { name: 'Plan seating' }).click();
  await expect(page.getByText(new RegExp(`Seated: ${EXAM_DAY} 10:00, \\d+ candidates in 1 rooms`))).toBeVisible();

  const duty = page.getByRole('region', { name: 'Invigilators' });
  await choose(duty.getByLabel('Sitting'), EXAM_DAY);
  await duty.getByLabel('Room').selectOption({ label: '101' });
  await duty.getByLabel('Invigilator').selectOption({ label: 'Faculty One' });
  await duty.getByRole('button', { name: 'Put on duty' }).click();
  await expect(duty.getByRole('table', { name: 'Duties' })).toContainText('Faculty One');

  await page.getByRole('button', { name: 'Publish to students' }).click();
  await expect(page.getByText('Published. Students can now see their timetable, seats and hall tickets, and have been told.')).toBeVisible();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add paper' })).toHaveCount(0);
});

test('Rohan finds his seat and downloads his hall ticket on a phone', async ({ page }) => {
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
  await expect(s).toContainText(/101 \(Room 101\), seat \d+/);
  await expect(s).toContainText('Report 30 minutes early');
  const download = page.waitForEvent('download');
  await s.getByRole('link', { name: 'Download hall ticket' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^hall-ticket-DEC26-\d{4}\.pdf$/);
  expect(readFileSync(await file.path(), 'latin1').startsWith('%PDF-1.4')).toBe(true);
  await page.goto('/portal/notifications');
  await expect(page.getByText(`Hall ticket ready: ${SESSION}`)).toBeVisible();
});

test('Faculty One sees the invigilation duty', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My exam duties' }).click();
  const list = page.getByRole('list', { name: 'My exam duties' });
  await expect(list).toContainText(`${EXAM_DAY}, 10:00 to 13:00 · 101 Room 101`);
  await expect(list).toContainText(SESSION);
});
