import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the admin story (see playwright.config.ts), which turned on MFA for the admin.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());

test('the admin adds a programme category and two subjects', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Programme categories', exact: true }).click();
  await page.getByRole('button', { name: 'New category' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
  await dialog.getByRole('textbox', { name: 'Code *', exact: true }).fill('UG');
  await dialog.getByRole('textbox', { name: 'Name *', exact: true }).fill('Undergraduate');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('cell', { name: 'Undergraduate', exact: true })).toBeVisible();

  await nav(page).getByRole('link', { name: 'Subjects', exact: true }).click();
  for (const [code, name] of [['COM101', 'Financial Accounting'], ['COM102', 'Business Economics']]) {
    await page.getByRole('button', { name: 'New subject' }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
    await dialog.getByRole('textbox', { name: 'Code *', exact: true }).fill(code);
    await dialog.getByRole('textbox', { name: 'Name *', exact: true }).fill(name);
    await dialog.getByLabel('Type').selectOption({ label: 'Theory' });
    await dialog.getByLabel('Credits').fill('4');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }
});

test('the admin creates a regulation, checks a sample and publishes it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Regulations', exact: true }).click();
  await page.getByRole('button', { name: 'New regulation' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
  await dialog.getByLabel('University or board').selectOption({ label: 'Demo State University' });
  await dialog.getByRole('textbox', { name: 'Code *', exact: true }).fill('CBCS-2026');
  await dialog.getByRole('textbox', { name: 'Name *', exact: true }).fill('CBCS regulations 2026');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name: 'Versions' }).first().click();

  await expect(page.getByRole('heading', { name: 'CBCS regulations 2026' })).toBeVisible();
  await page.getByRole('button', { name: 'New version' }).click();
  await page.getByRole('dialog').getByLabel('Effective from').fill('2026-06-01');
  await page.getByRole('dialog').getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: /Version 1/ })).toBeVisible();
  await expect(page.getByText('This is a draft.')).toBeVisible();

  // Preview: 30/40 internal + 50/60 external = 80% → A+
  await page.getByLabel('internal marks obtained').fill('30');
  await page.getByLabel('external marks obtained').fill('50');
  await page.getByLabel('Attendance %').fill('82');
  await page.getByRole('button', { name: 'Check' }).click();
  await expect(page.getByText('Pass · grade A+ (9 points) · aggregate 80%')).toBeVisible();

  // A rule the server refuses is explained, not saved.
  await page.getByRole('button', { name: 'Edit rules' }).click();
  const editor = page.getByRole('dialog').getByLabel('Rules (JSON)');
  const json = JSON.parse(await editor.inputValue());
  json.attendance.condonationPercent = 90;
  await editor.fill(JSON.stringify(json, null, 2));
  await page.getByRole('dialog').getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('dialog').getByText(/condonation cannot exceed/)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByLabel('Reason (saved in the audit log)').fill('Approved by the academic council');
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('button', { name: 'Retire' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit rules' })).toHaveCount(0);
});

test('the admin builds a six-semester programme, adds subjects and publishes it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Programmes', exact: true }).click();
  await page.getByRole('button', { name: 'New programme' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await dialog.getByLabel('Category').selectOption({ label: 'Undergraduate' });
  await dialog.getByLabel('University or board').selectOption({ label: 'Demo State University' });
  await dialog.getByRole('textbox', { name: 'Code *', exact: true }).fill('BCOM');
  await dialog.getByRole('textbox', { name: 'Name *', exact: true }).fill('Bachelor of Commerce');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name: 'Versions' }).first().click();

  await page.getByRole('button', { name: 'New version' }).click();
  const v = page.getByRole('dialog');
  await v.getByLabel('Version label').fill('2026');
  await v.getByLabel('Regulation').selectOption({ label: 'CBCS regulations 2026 · version 1' });
  await v.getByLabel('Minimum credits to complete').fill('132');
  await v.getByRole('button', { name: 'Create draft' }).click();

  await expect(page.getByRole('heading', { name: 'BCOM · version 2026' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Semester 6' })).toBeVisible();
  const sem1 = page.getByRole('region', { name: 'Semester 1' });
  for (const code of ['COM101', 'COM102']) {
    await sem1.getByRole('button', { name: 'Add subject' }).click();
    const select = page.getByRole('dialog').getByLabel('Subject');
    await expect(select.locator('option', { hasText: code })).toHaveCount(1);
    await select.selectOption((await select.locator('option', { hasText: code }).getAttribute('value'))!);
    await page.getByRole('dialog').getByRole('button', { name: 'Add' }).click();
    await expect(sem1.getByRole('cell', { name: code, exact: true })).toBeVisible();
  }
  await expect(sem1).toContainText('8 core credits');

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('This version is published.')).toBeVisible();
  await expect(sem1.getByRole('button', { name: 'Add subject' })).toHaveCount(0);
});
