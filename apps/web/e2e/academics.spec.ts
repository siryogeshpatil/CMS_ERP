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
  for (const [code, name] of [['COM101', 'Financial Accounting'], ['COM102', 'Business Economics'], ['COM301', 'Marketing Management'], ['COM302', 'Advanced Accounting']]) {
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
  // The dialog fills the editor after it opens; wait for the rules before reading them.
  await expect(editor).toHaveValue(/"attendance"/);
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
  // Semester 3 has two electives in one group; students choose one (see the electives stories).
  const sem3 = page.getByRole('region', { name: 'Semester 3' });
  for (const code of ['COM301', 'COM302']) {
    await sem3.getByRole('button', { name: 'Add subject' }).click();
    const dlg = page.getByRole('dialog');
    const select = dlg.getByLabel('Subject');
    await select.selectOption((await select.locator('option', { hasText: code }).getAttribute('value'))!);
    await dlg.getByLabel('Elective').check();
    await dlg.getByLabel('Elective group').fill('Discipline');
    await dlg.getByRole('button', { name: 'Add' }).click();
    await expect(sem3.getByRole('cell', { name: code, exact: true })).toBeVisible();
  }

  // Outcomes are set while the version is a draft.
  await page.getByRole('link', { name: 'Outcomes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Outcomes · BCOM 2026' })).toBeVisible();
  for (const [code, statement] of [['PO1', 'Apply accounting principles to business decisions'], ['PO2', 'Communicate financial information clearly']]) {
    await page.getByRole('button', { name: 'Add programme outcome' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Code').fill(code);
    await d.getByLabel('Statement').fill(statement);
    await d.getByRole('button', { name: 'Add' }).click();
    await expect(d).toBeHidden();
  }
  await page.getByRole('button', { name: 'Add course outcome' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Subject').selectOption({ label: 'COM101 · Financial Accounting (Semester 1)' });
  await d.getByLabel('Code').fill('CO1');
  await d.getByLabel('Statement').fill('Prepare final accounts of a sole trader');
  await d.getByLabel("Bloom's level").selectOption({ label: 'Apply' });
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();
  // A duplicate code is refused by the server, and the reason is shown.
  await page.getByRole('button', { name: 'Add course outcome' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Subject').selectOption({ label: 'COM101 · Financial Accounting (Semester 1)' });
  await d.getByLabel('Code').fill('CO1');
  await d.getByLabel('Statement').fill('A second outcome with the same code');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d.getByRole('alert')).toBeVisible();
  await d.getByRole('button', { name: 'Cancel' }).click();

  const matrix = page.getByRole('region', { name: 'CO-PO matrix' });
  const saved = () => page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/mappings'));
  let put = saved();
  await matrix.getByLabel('COM101 CO1 to PO1').selectOption('3');
  await put;
  await expect(matrix.getByLabel('COM101 CO1 to PO1')).toBeEnabled();
  put = saved();
  await matrix.getByLabel('COM101 CO1 to PO2').selectOption('1');
  await put;
  await expect(matrix.getByLabel('COM101 CO1 to PO2')).toBeEnabled();
  await page.reload();
  await expect(page.getByRole('region', { name: 'CO-PO matrix' }).getByLabel('COM101 CO1 to PO1')).toHaveValue('3');
  await expect(page.getByRole('region', { name: 'CO-PO matrix' }).getByLabel('COM101 CO1 to PO2')).toHaveValue('1');
  await page.getByRole('link', { name: 'Version 2026' }).click();

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('This version is published.')).toBeVisible();
  await expect(sem1.getByRole('button', { name: 'Add subject' })).toHaveCount(0);
});

test('published outcomes are read-only', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Programmes', exact: true }).click();
  await page.getByRole('link', { name: 'Versions' }).first().click();
  await page.getByRole('main').getByRole('link', { name: 'Structure', exact: true }).first().click();
  await page.getByRole('link', { name: 'Outcomes', exact: true }).click();
  await expect(page.getByText('This version is published.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add programme outcome' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'CO-PO matrix' }).getByLabel('COM101 CO1 to PO1')).toHaveText('3');
});

test('the admin writes a syllabus with units and topics', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Subjects', exact: true }).click();
  await page.getByRole('row', { name: /COM101/ }).getByRole('link', { name: 'Syllabus' }).click();
  await expect(page.getByRole('heading', { name: 'COM101 · Financial Accounting' })).toBeVisible();
  for (const [title, hours] of [['Accounting concepts', '12'], ['Final accounts', '15']]) {
    await page.getByRole('button', { name: 'Add unit' }).click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Title').fill(title);
    await d.getByLabel('Planned hours').fill(hours);
    await d.getByRole('button', { name: 'Add' }).click();
    await expect(d).toBeHidden();
  }
  const unit1 = page.getByRole('region', { name: 'Unit 1' });
  await unit1.getByRole('button', { name: 'Add topic' }).click();
  await page.getByRole('dialog').getByLabel('Title').fill('Double-entry system');
  await page.getByRole('dialog').getByRole('button', { name: 'Add' }).click();
  await expect(unit1.getByText('1.1 Double-entry system')).toBeVisible();
  await expect(page.getByText('2 units · 27 planned hours')).toBeVisible();

  await page.getByRole('button', { name: 'Delete unit 2' }).click();
  await expect(page.getByRole('region', { name: 'Unit 2' })).toHaveCount(0);
});

test('the admin sets up an academic year with a term and holidays', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Academic calendar', exact: true }).click();
  await page.getByRole('button', { name: 'New academic year' }).click();
  const y = page.getByRole('dialog');
  await y.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await y.getByLabel('Label').fill('2026-27');
  await y.getByLabel('Start date').fill('2026-06-01');
  await y.getByLabel('End date').fill('2027-05-31');
  await y.getByRole('button', { name: 'Create' }).click();
  await expect(y).toBeHidden();
  await page.getByRole('row', { name: /2026-27/ }).getByRole('link', { name: 'Calendar' }).click();
  await expect(page.getByRole('heading', { name: 'Academic year 2026-27' })).toBeVisible();

  await page.getByRole('button', { name: 'Add term' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Semester 1');
  await d.getByLabel('Start date').fill('2026-06-15');
  await d.getByLabel('End date').fill('2026-11-15');
  await d.getByLabel('Programme').selectOption({ label: 'BCOM 2026' });
  await d.getByLabel('Period').selectOption('1');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('region', { name: 'Terms' })).toContainText('BCOM 2026 · period 1');

  // Dates outside the year are refused by the server, and the reason is shown.
  await page.getByRole('button', { name: 'Add event' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Type').selectOption({ label: 'Holiday' });
  await d.getByLabel('Title').fill('Too early');
  await d.getByLabel('Start date').evaluate((el: HTMLInputElement) => el.removeAttribute('min'));
  await d.getByLabel('Start date').fill('2026-05-01');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d.getByText(/within the academic year/i)).toBeVisible();

  await d.getByLabel('Title').fill('Independence Day');
  await d.getByLabel('Start date').fill('2026-08-15');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();
  const cal = page.getByRole('region', { name: 'Calendar' });
  await expect(cal.getByRole('cell', { name: 'Independence Day', exact: true })).toBeVisible();

  await cal.getByRole('button', { name: 'Cancel Independence Day' }).click();
  await expect(cal.getByRole('button', { name: 'Cancel Independence Day' })).toHaveCount(0);
});
