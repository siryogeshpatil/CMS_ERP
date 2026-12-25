import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the teaching plans. The admin asked for a ₹20,000 government freeship on Rohan Deshmukh's BCom first
// year 2026-27 invoice, which only someone else may approve; here a second officer has approved it
// (written to the database, as the API tests cover approving). The accounts office claims it back
// from the government, records the sanction and a first instalment, and sees what is outstanding.
test.describe.configure({ mode: 'serial' });

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const asAdmin = (page: Page) => signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
const COLLEGE = 'Demo Arts and Commerce College';

test('the accounts office claims an approved freeship back and records what the government pays', async ({ page }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  await db.query(`update fin.concessions x set status = 'approved', decided_by = (select id from iam.users where email = 'faculty.one@demo.test'), decided_at = now(),
                         decision_note = 'Sanction letter seen'
                   where x.scheme_name = 'Government freeship' and x.status = 'pending'`);
  await db.end();

  await asAdmin(page);
  await nav(page).getByRole('link', { name: 'Government reimbursements' }).click();
  await expect(page.getByRole('heading', { name: 'Government reimbursements' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  const todo = page.getByRole('region', { name: 'Still to claim' }).getByRole('row', { name: /FREESHIP/ });
  await expect(todo).toContainText('2026-27');
  await expect(todo).toContainText('₹20,000');
  await todo.getByRole('button', { name: 'Start a claim' }).click();

  await expect(page.getByRole('heading', { name: /^Claim DAC\/CLM\/\d{4}\/00001$/ })).toBeVisible();
  const rohan = page.getByRole('region', { name: 'Students in the claim' }).getByRole('row', { name: 'Rohan Deshmukh' });
  await expect(rohan).toContainText('MAHADBT-2026-5512');
  await expect(rohan).toContainText('₹20,000');

  await page.getByRole('button', { name: 'Submit to the government' }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Portal reference *').fill('MAHADBT/BILL/2026/0042');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(page.getByText('Submitted', { exact: true })).toBeVisible();

  // The government sanctions ₹18,000 of the ₹20,000, and pays ₹10,000 first.
  await rohan.getByRole('button', { name: 'Sanctioned' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Amount sanctioned (₹) *').fill('18000');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  await expect(rohan).toContainText('Sanctioned ₹18,000');

  await page.getByRole('button', { name: 'Record money received' }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Amount (₹) *').fill('25000');
  await d.getByLabel('Bank reference (UTR) *').fill('SBIN0026001234');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d.getByText(/Received \(25000(\.00)?\) would be more than sanctioned/)).toBeVisible();
  await d.getByLabel('Amount (₹) *').fill('10000');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(d).toBeHidden();
  const totals = page.getByRole('region', { name: 'Totals' });
  await expect(totals).toContainText('Received₹10,000');
  await expect(totals).toContainText('Outstanding₹8,000');
  await expect(page.getByRole('region', { name: 'Money received' })).toContainText('SBIN0026001234');

  await nav(page).getByRole('link', { name: 'Government reimbursements' }).click();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await expect(page.getByRole('region', { name: 'Still to claim' })).toContainText('Every approved government freeship and scholarship is in a claim.');
  const claim = page.getByRole('region', { name: 'Claims' }).getByRole('row', { name: /CLM/ });
  await expect(claim).toContainText('MAHADBT/BILL/2026/0042');
  await expect(claim).toContainText('₹8,000');
});
