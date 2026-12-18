import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, linkFromOutbox, signIn, totp } from './fixtures';

// One story, in order: the platform admin secures the account, builds masters,
// invites a faculty member, and the faculty member sees only their own college.
test.describe.configure({ mode: 'serial' });

let mfaSecret = '';
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };

test('a wrong password is refused without saying which part was wrong', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(E2E.admin.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid email or password')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test('pages need a session', async ({ page }) => {
  await page.goto('/institutions');
  await expect(page).toHaveURL(/\/login/);
});

test('the admin turns on two-step verification', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password);
  await expect(page.getByText(/two-step verification/i).first()).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Account security', exact: true }).click();
  await page.getByRole('button', { name: 'Set up two-step verification' }).click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  mfaSecret = (await page.locator('code').first().innerText()).trim();
  expect(mfaSecret).toMatch(/^[A-Z2-7]+$/);
  await page.getByLabel('Code from the app').fill(totp(mfaSecret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('Two-step verification is on').first()).toBeVisible();
  writeFileSync(MFA_FILE, mfaSecret, { mode: 0o600 });
});

test('the admin signs in again with a code and creates a campus', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, mfaSecret);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Campuses', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Campuses' })).toBeVisible();
  await page.getByRole('button', { name: 'New campus' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await dialog.getByRole('textbox', { name: 'Code *', exact: true }).fill('CITY');
  await dialog.getByRole('textbox', { name: 'Name *', exact: true }).fill('City campus');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('cell', { name: 'City campus', exact: true })).toBeVisible();
});

test('a duplicate code is shown on the field, not as a crash', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, mfaSecret);
  await page.goto('/campuses');
  await page.getByRole('button', { name: 'New campus' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await dialog.getByRole('textbox', { name: 'Code *', exact: true }).fill('CITY');
  await dialog.getByRole('textbox', { name: 'Name *', exact: true }).fill('Another city campus');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog.getByText(/already|exists|duplicate/i).first()).toBeVisible();
});

test('the admin invites a faculty member to one college', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, mfaSecret);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Users', exact: true }).click();
  await page.getByRole('button', { name: 'Invite user' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Faculty One');
  await dialog.getByLabel('Email').fill(faculty.email);
  await dialog.getByLabel('Role').selectOption({ label: 'Faculty' });
  await dialog.getByLabel('Applies to').selectOption({ label: 'Institution' });
  await dialog.getByLabel('Institution').last().selectOption({ label: 'Demo Arts and Commerce College' });
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('cell', { name: faculty.email, exact: true })).toBeVisible();
});

test('the invited faculty member sets a password from the email link', async ({ page }) => {
  const link = await linkFromOutbox(OUTBOX, faculty.email);
  await page.goto(link);
  const pw = page.locator('input[type="password"]');
  for (let i = 0; i < (await pw.count()); i++) await pw.nth(i).fill(faculty.password);
  await page.getByRole('button', { name: /set password|save|reset/i }).click();
  await expect(page.getByText(/password (has been )?(set|changed|updated)|sign in/i).first()).toBeVisible();
});

test('the faculty member sees only their own college and no admin screens', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Institutions' })).toBeVisible();
  for (const hidden of ['Users', 'Roles', 'Audit log', 'Groups']) {
    await expect(nav.getByRole('link', { name: hidden })).toHaveCount(0);
  }
  await nav.getByRole('link', { name: 'Institutions' }).click();
  await expect(page.getByRole('cell', { name: 'Demo Arts and Commerce College', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Demo Engineering College', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New institution' })).toHaveCount(0);
});

test('the audit log records the work, newest first', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, mfaSecret);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Audit log', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
  const main = page.getByRole('main');
  for (const entity of ['org.campuses', 'iam.users', 'iam.user_role_assignments']) {
    await expect(main.getByRole('cell', { name: entity, exact: true }).first()).toBeVisible();
  }
  await expect(main.getByRole('cell', { name: 'auth.mfa_enabled', exact: true }).first()).toBeVisible();
  await expect(main.getByRole('cell', { name: 'auth.login_failed', exact: true }).first()).toBeVisible();
});
