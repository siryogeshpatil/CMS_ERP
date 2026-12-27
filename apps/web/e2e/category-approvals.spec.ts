import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. The group adds the Scheduled Castes category, and the office sets up a scholarship
// relief workflow whose scholarship cell step applies only to students in that category.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const COLLEGE = 'Demo Arts and Commerce College';

test('the office adds an approval step only for students in a category', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Reservation categories', exact: true }).click();
  await page.getByRole('button', { name: 'New category' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Group').selectOption({ label: 'Demo Educational Group' });
  await d.getByRole('textbox', { name: 'Code *', exact: true }).fill('SC');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Scheduled Castes');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('cell', { name: 'Scheduled Castes', exact: true })).toBeVisible();

  await nav(page).getByRole('link', { name: 'Approval workflows' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New workflow' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Scholarship relief');
  let step = d.getByRole('group', { name: 'Step 1' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Vice principal');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Vice Principal' });
  await d.getByRole('button', { name: 'Add a step' }).click();
  step = d.getByRole('group', { name: 'Step 2' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Scholarship cell');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Institution Administrator' });
  await step.getByRole('group', { name: 'Only for students in these categories' }).getByRole('checkbox', { name: 'Scheduled Castes' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const item = page.getByRole('listitem', { name: 'Scholarship relief', exact: true });
  await expect(item).toContainText('Vice principal: Vice Principal, whole institution, within 48 hours');
  await expect(item).toContainText('Scholarship cell: Institution Administrator, whole institution, within 48 hours, only for students in Scheduled Castes');
});

test('the office adds an approval step only for final-year students of a programme', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Approval workflows' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New workflow' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Final-year requests');
  let step = d.getByRole('group', { name: 'Step 1' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Vice principal');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Vice Principal' });
  await d.getByRole('button', { name: 'Add a step' }).click();
  step = d.getByRole('group', { name: 'Step 2' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Placement officer');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Institution Administrator' });
  await step.getByRole('group', { name: 'Only for students of these programmes' }).getByRole('checkbox', { name: 'Bachelor of Commerce' }).check();
  await step.getByRole('group', { name: 'Only for students in these years of study' }).getByRole('checkbox', { name: '3rd year' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const item = page.getByRole('listitem', { name: 'Final-year requests', exact: true });
  await expect(item).toContainText('Placement officer: Institution Administrator, whole institution, within 48 hours, only for Bachelor of Commerce students, only in the 3rd year');

  // Editing keeps the choices.
  await item.getByRole('button', { name: 'Edit' }).click();
  step = page.getByRole('dialog').getByRole('group', { name: 'Step 2' });
  await expect(step.getByRole('group', { name: 'Only for students of these programmes' }).getByRole('checkbox', { name: 'Bachelor of Commerce' })).toBeChecked();
  await expect(step.getByRole('group', { name: 'Only for students in these years of study' }).getByRole('checkbox', { name: '3rd year' })).toBeChecked();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
});
