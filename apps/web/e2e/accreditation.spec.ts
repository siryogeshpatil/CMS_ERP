import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the attainment stories. The IQAC office sets up NAAC for the whole group as data (a
// 2024 manual with a criterion, a key indicator and two metrics), publishes it, records a value
// for 2026-27 with an uploaded document as evidence, finalises it and sees readiness move.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const COLLEGE = 'Demo Arts and Commerce College';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

test('the office builds and publishes the NAAC 2024 manual as data', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Frameworks' }).click();
  await expect(page.getByRole('heading', { name: 'Accreditation frameworks' })).toBeVisible();
  await page.getByRole('button', { name: 'New framework' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Used by').selectOption({ label: 'Every institution of the group' });
  await d.getByLabel('Code').fill('NAAC');
  await d.getByLabel('Name').fill('NAAC Assessment and Accreditation');
  await d.getByLabel('Accrediting body').fill('NAAC');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await page.getByRole('row', { name: 'NAAC' }).getByRole('link', { name: 'NAAC' }).click();
  await expect(page.getByRole('heading', { name: 'NAAC · NAAC Assessment and Accreditation' })).toBeVisible();

  await page.getByRole('button', { name: 'New version' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Label').fill('2024 manual');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'NAAC · 2024 manual' })).toBeVisible();

  await page.getByRole('button', { name: 'Add criterion' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('1');
  await d.getByLabel('Title').fill('Curricular Aspects');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const c1 = page.getByRole('region', { name: 'Criterion 1', exact: true });
  await c1.getByRole('button', { name: 'Add key indicator' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('1.1');
  await d.getByLabel('Title').fill('Curriculum Design and Development');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const ki = page.getByRole('region', { name: 'Criterion 1.1', exact: true });
  await expect(ki).toContainText('Key indicator');

  await ki.getByRole('button', { name: 'Add metric' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('1.1.1');
  await d.getByRole('textbox', { name: 'Metric *' }).fill('Programmes where syllabus revision was carried out');
  await d.getByRole('combobox', { name: 'Value *' }).selectOption({ label: 'Percentage' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await c1.getByRole('button', { name: 'Add metric' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Code').fill('1.2.1');
  await d.getByRole('textbox', { name: 'Metric *' }).fill('Feedback on the curriculum from stakeholders');
  await d.getByLabel('Kind').selectOption({ label: 'Qualitative' });
  await d.getByRole('combobox', { name: 'Value *' }).selectOption({ label: 'Description' });
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('listitem', { name: 'Metric 1.1.1' })).toContainText('Quantitative · Percentage');

  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published and frozen')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add criterion' })).toHaveCount(0);
});

test('the office records a value with evidence, finalises it and sees readiness', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Accreditation data' }).click();
  await expect(page.getByRole('heading', { name: 'Accreditation data' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Framework version').selectOption({ label: 'NAAC · 2024 manual' });
  await page.getByLabel('Academic year').selectOption({ label: '2026-27' });
  const total = page.getByRole('row', { name: 'All criteria' });
  await expect(total).toContainText('0 (0%)');

  const metric = page.getByRole('listitem', { name: 'Metric 1.1.1' });
  await expect(metric).toContainText('No value');
  await metric.getByRole('button', { name: 'Record' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Value (%)').fill('85');
  await d.getByLabel('Notes').fill('6 of 7 programmes revised by the Board of Studies');
  await d.getByRole('button', { name: 'Save draft' }).click();
  await expect(d).toBeHidden();
  await expect(metric).toContainText('85%');
  await expect(metric).toContainText('Draft');

  await metric.getByRole('button', { name: 'Add evidence' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Title').fill('Board of Studies minutes 2026');
  await d.getByLabel('File', { exact: true }).setInputFiles({ name: 'BoS minutes 2026.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(d.getByRole('checkbox', { name: /1\.1\.1/ })).toBeChecked();
  await d.getByRole('button', { name: 'Add evidence' }).click();
  await expect(d).toBeHidden();
  await expect(metric.getByRole('link', { name: 'Board of Studies minutes 2026' })).toBeVisible();

  await metric.getByRole('button', { name: 'Finalise' }).click();
  // "Final" alone also matches the Finalise button's own text; Reopen shows once it is saved.
  await expect(metric.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await expect(metric.getByRole('button', { name: 'Record' })).toHaveCount(0);
  await expect(total).toContainText('1 (50%)');
  await expect(page.getByRole('row', { name: '1 · Curricular Aspects' })).toContainText('1 (50%)');

  await nav(page).getByRole('link', { name: 'Evidence', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Accreditation evidence' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('row', { name: 'Board of Studies minutes 2026' });
  await expect(row).toContainText('1.1.1');
  await expect(row.getByRole('link', { name: 'BoS minutes 2026.pdf' })).toBeVisible();
});

test('teachers have no accreditation screens', async ({ page }) => {
  await signIn(page, faculty.email, faculty.password);
  await expect(nav(page).getByRole('link', { name: 'CO attainment' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Accreditation data' })).toHaveCount(0);
  await expect(nav(page).getByRole('link', { name: 'Frameworks' })).toHaveCount(0);
});

test('the IQAC records a meeting, approves its minutes and reports the action taken', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'IQAC meetings' }).click();
  await expect(page.getByRole('heading', { name: 'IQAC meetings' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New meeting' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Date').fill('2026-07-15');
  await d.getByLabel('Title').fill('IQAC meeting 1 of 2026-27');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'IQAC meeting 1 of 2026-27' })).toBeVisible();

  const record = page.getByRole('form', { name: 'Meeting record' });
  await record.getByLabel('Agenda').fill('1. Review of student feedback');
  await record.getByLabel('Present').fill('Principal (chair), IQAC coordinator, HODs');
  await record.getByLabel('Minutes').fill('Feedback of 2025-26 was reviewed and shared with departments.');
  const saved = page.waitForResponse((r) => r.url().includes('/accreditation/iqac/meetings/') && r.request().method() === 'PATCH' && r.ok());
  await record.getByRole('button', { name: 'Save' }).click();
  await saved;
  await page.getByRole('button', { name: 'Add an action' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('What is to be done').fill('Share department-wise feedback analysis with HODs');
  await d.getByLabel('Responsible').fill('IQAC coordinator');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('row', { name: 'Action 1' })).toContainText('Open');

  await page.getByRole('button', { name: 'Approve the minutes' }).click();
  await expect(page.getByText(/Minutes approved/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Meeting record' })).toContainText('Feedback of 2025-26 was reviewed');
  await page.getByRole('row', { name: 'Action 1' }).getByRole('button', { name: 'Progress' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Status').selectOption('done');
  await d.getByLabel('Action taken').fill('Shared on the portal with each HOD');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('row', { name: 'Action 1' })).toContainText('Shared on the portal with each HOD');
  await expect(page.getByRole('row', { name: 'Action 1' })).toContainText('Done');

  await page.getByRole('link', { name: 'All IQAC meetings' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const row = page.getByRole('row', { name: 'IQAC meeting 1 of 2026-27' });
  await expect(row).toContainText('Approved');
  await expect(row).toContainText('1 (0 pending)');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download CSV' }).click();
  const file = await download;
  expect(readFileSync(await file.path(), 'utf8')).toContain('Shared on the portal with each HOD');
});

test('the IQAC records an academic audit and tracks compliance with it', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Academic audits' }).click();
  await expect(page.getByRole('heading', { name: 'Academic audits' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New audit' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Academic year').selectOption({ label: '2026-27' });
  await d.getByLabel('Date').fill('2026-11-20');
  await d.getByLabel('Kind').selectOption('external');
  await d.getByLabel('Auditors').fill('Dr A. Kulkarni, external expert');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Academic audit: Whole institution' })).toBeVisible();

  const report = page.getByRole('form', { name: 'Audit report' });
  await report.getByLabel('Findings').fill('Lesson plans were incomplete in two courses.');
  const saved = page.waitForResponse((r) => r.url().includes('/accreditation/audits/') && r.request().method() === 'PATCH' && r.ok());
  await report.getByRole('button', { name: 'Save' }).click();
  await saved;
  await page.getByRole('button', { name: 'Add a recommendation' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Recommendation').fill('Publish lesson plans before term starts');
  await d.getByLabel('Responsible').fill('Heads of department');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();
  await page.getByRole('button', { name: 'Approve the report' }).click();
  await expect(page.getByText(/Report approved/)).toBeVisible();

  const rec = page.getByRole('row', { name: 'Recommendation 1' });
  await rec.getByRole('button', { name: 'Compliance' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Status').selectOption('complied');
  await d.getByLabel('What was done').fill('All lesson plans are on the portal');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(rec).toContainText('Complied');

  await page.getByRole('link', { name: 'All academic audits' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByLabel('Academic year').selectOption({ label: '2026-27' });
  await expect(page.getByRole('row', { name: 'Whole institution 2026-11-20' })).toContainText('1 (0 pending)');
  const download = page.waitForEvent('download');
  await page.getByRole('region', { name: 'Compliance report' }).getByRole('link', { name: 'Download CSV' }).click();
  expect(readFileSync(await (await download).path(), 'utf8')).toContain('All lesson plans are on the portal');
});

test('the IQAC plans the NAAC peer-team visit and shares its schedule', async ({ page }) => {
  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Peer-team visits' }).click();
  await expect(page.getByRole('heading', { name: 'Peer-team visits' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New visit' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Framework').selectOption({ label: 'NAAC Assessment and Accreditation (NAAC)' });
  await d.getByLabel('Title').fill('NAAC cycle 2 peer team visit');
  await d.getByLabel('From').fill('2027-02-10');
  await d.getByLabel('To').fill('2027-02-11');
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'NAAC cycle 2 peer team visit' })).toBeVisible();

  await page.getByRole('button', { name: 'Add a team member' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Dr S. Rao');
  await d.getByLabel('Role').selectOption('chair');
  await d.getByLabel('Designation and institution').fill('Vice-Chancellor, a state university');
  await d.getByRole('button', { name: 'Add' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByRole('region', { name: 'Visiting team' })).toContainText('Dr S. Rao, Chair');

  for (const [from, to, activity] of [
    ['11:00', '12:00', 'Visit to the commerce department'],
    ['09:30', '10:30', 'Presentation by the principal'],
  ]) {
    await page.getByRole('button', { name: 'Add a session' }).click();
    d = page.getByRole('dialog');
    await d.getByLabel('Day').fill('2027-02-10');
    await d.getByLabel('From').fill(from);
    await d.getByLabel('To').fill(to);
    await d.getByLabel('Activity').fill(activity);
    await d.getByLabel('Venue').fill('Seminar hall');
    await d.getByRole('button', { name: 'Save' }).click();
    await expect(d).toBeHidden();
  }
  const rows = page.getByRole('region', { name: 'Schedule' }).getByRole('row');
  await expect(rows.first()).toContainText('Presentation by the principal');
  const download = page.waitForEvent('download');
  await page.getByRole('region', { name: 'Schedule' }).getByRole('link', { name: 'Download CSV' }).click();
  expect(readFileSync(await (await download).path(), 'utf8')).toContain('Visit to the commerce department');

  await page.getByRole('button', { name: 'Mark the visit completed' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Outcome').fill('Grade A awarded; exit meeting held');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Visit completed: Grade A awarded/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add a session' })).toHaveCount(0);
});
