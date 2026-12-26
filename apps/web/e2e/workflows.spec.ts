import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, linkFromOutbox, signIn } from './fixtures';

// Runs after the email and SMS stories. The college appoints a vice principal, sets up an
// approval workflow for staff letters, and Faculty One asks for an experience letter, which the
// vice principal approves with a comment.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const vp = { name: 'Meera Kulkarni', email: 'vp.meera@demo.test', password: 'Approve-Carefully-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const TITLE = 'Experience letter for visa';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

test('the office appoints a vice principal and sets up a workflow for staff letters', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Users', exact: true }).click();
  await page.getByRole('button', { name: 'Invite user' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Full name').fill(vp.name);
  await d.getByLabel('Email').fill(vp.email);
  await d.getByLabel('Role').selectOption({ label: 'Vice Principal' });
  await d.getByLabel('Applies to').selectOption({ label: 'Institution' });
  await d.getByLabel('Institution').last().selectOption({ label: COLLEGE });
  await d.getByRole('button', { name: 'Send invitation' }).click();
  await expect(d).toBeHidden();

  await nav(page).getByRole('link', { name: 'Approval workflows' }).click();
  await expect(page.getByRole('heading', { name: 'Approval workflows' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New workflow' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Staff letters');
  const step = d.getByRole('group', { name: 'Step 1' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill("Vice principal's approval");
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Vice Principal' });
  await step.getByLabel('Where').selectOption('institution');
  await step.getByLabel('Hours').fill('24');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('listitem', { name: 'Staff letters' })).toContainText("Vice principal's approval: Vice Principal, whole institution, within 24 hours");

  await nav(page).getByRole('link', { name: 'Request types' }).click();
  await expect(page.getByRole('heading', { name: 'Request types' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New request type' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Experience letter');
  await d.getByRole('combobox', { name: 'Workflow *' }).selectOption({ label: 'Staff letters' });
  await d.getByRole('combobox', { name: 'Who can ask *' }).selectOption({ label: 'Staff' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('table', { name: 'Request types' })).toContainText('Experience letter');
});

test('the vice principal sets a password from the invitation', async ({ page }) => {
  const link = await linkFromOutbox(OUTBOX, vp.email);
  await page.goto(link);
  const pw = page.locator('input[type="password"]');
  for (let i = 0; i < (await pw.count()); i++) await pw.nth(i).fill(vp.password);
  await page.getByRole('button', { name: /set password|save|reset/i }).click();
  await expect(page.getByText(/password (has been )?(set|changed|updated)|sign in/i).first()).toBeVisible();
});

test('Faculty One asks for an experience letter', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Requests', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Requests', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New request' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('combobox', { name: 'Kind of request *' }).selectOption({ label: 'Experience letter' });
  await expect(d).toContainText('It needs 1 approval.');
  await d.getByRole('textbox', { name: 'Title *' }).fill(TITLE);
  await d.getByLabel('Details').fill('For the embassy, covering 2024 to date.');
  await d.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Steps' })).toContainText(`can be decided by ${vp.name}`);
  await expect(page.getByText('In progress')).toBeVisible();
  // The embassy wants a passport copy with it.
  await page.getByLabel('Add a file').setInputFiles({ name: 'Passport copy.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(page.getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Passport copy.pdf' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Attached a file: Passport copy.pdf');
});

test('the vice principal approves it with a comment, and Faculty One sees the outcome', async ({ page }) => {
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  await page.getByRole('listitem', { name: TITLE }).getByRole('link', { name: TITLE }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  // The approver opens the passport copy before deciding.
  const dl = page.waitForEvent('download');
  await page.getByRole('list', { name: 'Files' }).getByRole('link', { name: 'Passport copy.pdf' }).click();
  expect(readFileSync(await (await dl).path()).equals(PDF)).toBe(true);
  await expect(page.getByLabel('Add a file')).toHaveCount(0);
  await page.getByLabel('Comment or reason').fill('Signed copy is ready at the office.');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  await expect(page.getByText('Nothing here.')).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Requests', exact: true }).click();
  const item = page.getByRole('region', { name: 'My requests' }).getByRole('listitem', { name: TITLE });
  await expect(item).toContainText('Approved');
  await item.getByRole('link', { name: TITLE }).click();
  const history = page.getByRole('region', { name: 'History' });
  await expect(history).toContainText(`${vp.name} approved (step 1)`);
  await expect(history).toContainText('Signed copy is ready at the office.');
  // The decision also reached Faculty One's inbox.
  await page.goto('/notifications');
  await expect(page.getByText(`Approved: ${TITLE}`)).toBeVisible();
});

// A Thursday at least three weeks away, clear of the leave taken in the HR story.
const leaveDay = (() => {
  let d = new Date(Date.now() + 21 * 86400000);
  while (d.getUTCDay() !== 4) d = new Date(d.getTime() + 86400000);
  return d.toISOString().slice(0, 10);
})();

test('the office sends leave through the workflow, and the vice principal approves Faculty One’s leave', async ({ page }) => {
  await asAdmin(page);
  // Leave of three days or more also goes to the office; a single day does not.
  await nav(page).getByRole('link', { name: 'Approval workflows' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('listitem', { name: 'Staff letters' }).getByRole('button', { name: 'Edit' }).click();
  const wd = page.getByRole('dialog');
  await wd.getByRole('button', { name: 'Add a step' }).click();
  const step = wd.getByRole('group', { name: 'Step 2' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Office for long leave');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Institution Administrator' });
  await step.getByLabel('Only for leave from (days)').fill('3');
  await step.getByRole('checkbox', { name: 'Casual leave', exact: true }).check();
  await wd.getByRole('button', { name: 'Save' }).click();
  await expect(wd).toBeHidden();
  await expect(page.getByRole('listitem', { name: 'Staff letters' })).toContainText(
    'Office for long leave: Institution Administrator, whole institution, within 48 hours, only for leave of 3 days or more, only for Casual leave',
  );

  await nav(page).getByRole('link', { name: 'Leave types and rules' }).click();
  await expect(page.getByRole('heading', { name: 'Leave types and rules' })).toBeVisible();
  const rules = page.getByRole('form', { name: 'Leave year and weekly off' });
  // Coming straight from another page, the first choice can land before the page is ready.
  await expect(async () => {
    await page.getByLabel('Institution').selectOption({ label: COLLEGE });
    await expect(rules).toBeVisible({ timeout: 2000 });
  }).toPass();
  await rules.getByLabel('Approval workflow for leave').selectOption({ label: 'Staff letters' });
  await rules.getByRole('button', { name: 'Save' }).click();
  await expect(rules).toContainText('Saved');

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  await page.getByRole('button', { name: 'Apply for leave' }).click();
  const d = page.getByRole('dialog');
  const type = d.getByLabel('Leave type');
  await type.selectOption((await type.locator('option', { hasText: 'Casual leave' }).getAttribute('value'))!);
  await d.getByLabel('From').fill(leaveDay);
  await d.getByLabel('Reason').fill('Sister’s wedding');
  await d.getByRole('button', { name: 'Apply' }).click();
  const item = page.getByRole('listitem', { name: `Casual leave ${leaveDay}` });
  await expect(item).toContainText('Pending');
  await expect(item).toContainText("With Vice principal's approval");

  await page.context().clearCookies();
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  const task = page.getByRole('listitem', { name: /^Casual leave · / });
  await expect(task).toContainText('Faculty One');
  await task.getByRole('link').first().click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'My HR' }).click();
  await expect(page.getByRole('listitem', { name: `Casual leave ${leaveDay}` })).toContainText('Approved');
});

test('the office sends fee relief through the workflow, and deciding it needs MFA', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Scholarships and discounts' }).click();
  await page.getByLabel('Institution').first().selectOption({ label: COLLEGE });
  const relief = page.getByRole('form', { name: 'Relief approval' });
  await relief.getByLabel('Approval workflow for relief').selectOption({ label: 'Staff letters' });
  await relief.getByRole('button', { name: 'Save' }).click();
  await expect(relief).toContainText('Saved');

  await page.getByRole('button', { name: 'New scheme' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Institution').selectOption({ label: COLLEGE });
  await d.getByLabel('Code').fill('SIBLING');
  await d.getByLabel('Name *').fill('Sibling discount');
  await d.getByLabel('Kind').selectOption('discount');
  await d.getByLabel('Funded by').selectOption('institution');
  await d.getByLabel('Worth').selectOption('fixed');
  await d.getByLabel('Amount (₹)').fill('1000');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('row', { name: 'Sibling discount' })).toContainText('₹1,000.00 off the invoice');

  await nav(page).getByRole('link', { name: 'Invoices', exact: true }).click();
  await page.getByLabel('Search').fill('Rohan');
  await page.getByRole('row', { name: /Rohan Deshmukh/ }).filter({ hasText: 'BCom first year 2026-27' }).getByRole('link').click();
  await page.getByRole('button', { name: 'Apply scholarship or discount' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Scheme').selectOption({ label: 'Sibling discount (Discount)' });
  await d.getByLabel('Reason').fill('Sister in the second year');
  await d.getByRole('button', { name: 'Send for approval' }).click();
  await expect(d).toBeHidden();

  await nav(page).getByRole('link', { name: 'Fee approvals' }).click();
  await expect(page.getByRole('listitem', { name: 'Sibling discount for Rohan Deshmukh' })).toContainText("In approvals: Vice principal's approval");

  // The vice principal signs in without MFA: the workflow lets them decide the step, but money
  // decisions still need MFA.
  await page.context().clearCookies();
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  const task = page.getByRole('listitem', { name: /^Sibling discount · / });
  await expect(task).toContainText('Fee relief');
  await expect(task).not.toContainText('Rohan');
  await task.getByRole('link').first().click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText(/Enable MFA on your account/)).toBeVisible();
});

test('a late attendance correction goes through the workflow, and the vice principal turns it down', async ({ page }) => {
  // Close the marking window for now and send corrections through the staff letters workflow.
  const setUp = async (hours: string, workflow: string) => {
    await nav(page).getByRole('link', { name: 'Attendance settings' }).click();
    await page.getByLabel('Institution').selectOption({ label: COLLEGE });
    await expect(page.getByLabel(/Marking window/)).toBeEnabled();
    await page.getByLabel(/Marking window/).fill(hours);
    await page.getByLabel('Approval workflow for corrections').selectOption({ label: workflow });
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
  };
  await asAdmin(page);
  await setUp('0', 'Staff letters');

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Lectures', exact: true }).click();
  await page.getByRole('row', { name: /COM101 Lecture/ }).first().getByRole('link', { name: 'COM101 Lecture' }).click();
  const reg = page.getByRole('region', { name: 'Attendance register' });
  await reg.getByRole('row', { name: /Rohan Deshmukh/ }).getByRole('button', { name: 'Request correction' }).click();
  const d = page.getByRole('dialog');
  const to = d.getByLabel('Correct mark');
  await to.selectOption((await to.locator('option', { hasText: 'Absent' }).getAttribute('value'))!);
  await d.getByLabel('Reason').fill('Left after the first ten minutes');
  await d.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('Correction requested.')).toBeVisible();

  await nav(page).getByRole('link', { name: 'Attendance corrections' }).click();
  await expect(page.getByRole('link', { name: "In approvals: Vice principal's approval" })).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  const task = page.getByRole('listitem', { name: /^COM101 lecture / });
  await expect(task).toContainText('Attendance correction');
  await expect(task).not.toContainText('Rohan');
  await task.getByRole('link').first().click();
  await page.getByLabel('Comment or reason').fill('The register shows him present all hour');
  await page.getByRole('button', { name: 'Do not approve' }).click();
  await expect(page.getByText('Not approved', { exact: true }).first()).toBeVisible();

  await page.context().clearCookies();
  await asAdmin(page);
  await setUp('48', 'None: decide corrections directly');
  await nav(page).getByRole('link', { name: 'Attendance corrections' }).click();
  await page.getByLabel('Show').selectOption('rejected');
  await expect(page.getByText('The register shows him present all hour')).toBeVisible();
});

test('the office adds a trustee step that applies only to large fee relief', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Approval workflows' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New workflow' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name *', exact: true }).fill('Fee relief');
  let step = d.getByRole('group', { name: 'Step 1' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Vice principal');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Vice Principal' });
  await d.getByRole('button', { name: 'Add a step' }).click();
  step = d.getByRole('group', { name: 'Step 2' });
  await step.getByRole('textbox', { name: 'Step name *' }).fill('Trustee');
  await step.getByRole('combobox', { name: 'Decided by *' }).selectOption({ label: 'Institution Administrator' });
  await step.getByLabel('Only from ₹').fill('25000');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const item = page.getByRole('listitem', { name: 'Fee relief', exact: true });
  await expect(item).toContainText('Vice principal: Vice Principal, whole institution, within 48 hours');
  await expect(item).toContainText('Trustee: Institution Administrator, whole institution, within 48 hours, only from ₹25,000.00');
});

test('the vice principal hands approvals to Faculty One while away, then ends it early', async ({ page }) => {
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Stand-ins' }).click();
  const form = page.getByRole('form', { name: 'New stand-in' });
  const who = form.getByLabel('Stand-in');
  await who.selectOption((await who.locator('option', { hasText: 'Faculty One' }).getAttribute('value'))!);
  await form.getByLabel('Until').fill(leaveDay);
  await form.getByLabel('Note').fill('At the university for evaluation');
  await form.getByRole('button', { name: 'Hand over' }).click();
  await expect(page.getByText(/Faculty One will decide your approval steps/)).toBeVisible();
  const item = page.getByRole('listitem', { name: 'Faculty One for Meera Kulkarni' });
  await expect(item).toContainText('In effect');

  // Faculty One now sees what waits for the vice principal, such as the sibling discount.
  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  await expect(page.getByRole('listitem', { name: /^Sibling discount · / })).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Stand-ins' }).click();
  await item.getByRole('button', { name: 'End now' }).click();
  await expect(item).toContainText('Ended early');

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Approvals' })).toBeVisible();
  await expect(page.getByRole('listitem', { name: /^Sibling discount · / })).toHaveCount(0);
});

test('the office has the vice principal’s fee relief step escalate to the office when overdue', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Approval workflows' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const item = page.getByRole('listitem', { name: 'Fee relief', exact: true });
  await item.getByRole('button', { name: 'Edit' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('group', { name: 'Step 1' }).getByLabel('If overdue, also').selectOption({ label: 'Institution Administrator' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(item).toContainText('Vice principal: Vice Principal, whole institution, within 48 hours; if overdue, also Institution Administrator');
});

test('the office has experience letters issued on approval, and Faculty One downloads one', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Request types' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'Edit Experience letter' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Certificate or letter title').fill('Experience Certificate');
  await d.getByLabel('Letter text').fill('This is to certify that {{nmae}} works at {{institution}}.');
  await d.getByLabel('Signed by').fill('Principal');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toContainText('unknown placeholder {{nmae}}');
  await d.getByLabel('Letter text').fill('This is to certify that {{name}} has worked at {{institution}}.\n\nIssued for: {{details}}');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('table', { name: 'Request types' })).toContainText('Experience Certificate');

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await nav(page).getByRole('link', { name: 'Requests', exact: true }).click();
  await page.getByRole('button', { name: 'New request' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('combobox', { name: 'Kind of request *' }).selectOption({ label: 'Experience letter' });
  await d.getByRole('textbox', { name: 'Title *' }).fill('Experience certificate for a bank loan');
  await d.getByLabel('Details').fill('a home loan application');
  await d.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('heading', { name: 'Experience certificate for a bank loan' })).toBeVisible();
  const at = page.url();

  await page.context().clearCookies();
  await signIn(page, vp.email, vp.password);
  await nav(page).getByRole('link', { name: 'Approvals', exact: true }).click();
  await page.getByRole('link', { name: 'Experience certificate for a bank loan' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, faculty.email, faculty.password);
  await page.goto(at);
  await expect(page.getByText(/Experience Certificate issued under .+\/LTR\/\d{4}\/\d{5}/)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Experience Certificate' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/-LTR-\d{4}-\d{5}\.pdf$/);
  expect(readFileSync(await file.path(), 'latin1').startsWith('%PDF-1.4')).toBe(true);
});
