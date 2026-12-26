import { expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { signIn } from './fixtures';

// Runs after the elective minimums story. Faculty One also teaches COM101 to BCOM-2026 in a later
// term of 2026-27 (written to the database, as the API tests cover setting up classes), and starts
// that class's plan from the one approved in the teaching plans story.
test.describe.configure({ mode: 'serial' });

const faculty = { email: 'faculty.one@demo.test', password: 'Teach-Securely-2026!' };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('the teacher starts a new term’s plan from the earlier one', async ({ page }: { page: Page }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  const old = (
    await db.query(`select t.*, a.batch_id, a.subject_id, a.faculty_user_id from acad.academic_terms t join tt.teaching_assignments a on a.term_id = t.id
                     join acad.subjects s on s.id = a.subject_id where t.label = 'Teaching term' and s.code = 'COM101'`)
  ).rows[0];
  const term = (
    await db.query(
      `insert into acad.academic_terms (group_id, institution_id, academic_year_id, programme_version_id, period_seq, label, start_date, end_date)
       values ($1, $2, $3, $4, $5, 'Second term', $6, $7) returning id`,
      [old.group_id, old.institution_id, old.academic_year_id, old.programme_version_id, old.period_seq, day(40), day(120)],
    )
  ).rows[0].id;
  await db.query(`insert into tt.teaching_assignments (group_id, institution_id, term_id, batch_id, subject_id, faculty_user_id) values ($1, $2, $3, $4, $5, $6)`, [
    old.group_id, old.institution_id, term, old.batch_id, old.subject_id, old.faculty_user_id,
  ]);
  await db.end();

  await signIn(page, faculty.email, faculty.password);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Teaching plans' }).click();
  await expect(page.getByRole('heading', { name: 'Teaching plans' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'COM101' }).filter({ hasText: 'Second term' });
  await expect(row).toContainText('Not started');
  await row.getByRole('link', { name: /COM101/ }).click();

  const earlier = page.getByRole('region', { name: 'Start from an earlier plan' });
  await expect(earlier).toContainText('Teaching term');
  await earlier.getByRole('button', { name: 'Copy this plan' }).click();
  await expect(earlier).toBeHidden();
  await expect(page.getByRole('row', { name: /Double-entry system/ })).toBeVisible();
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
});
