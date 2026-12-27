import { expect, test } from '@playwright/test';
import pg from 'pg';

// Runs after the certificate check stories. An employer holding Rohan's grade card, printed in the grade card stories, scans
// its QR code on a phone without signing in and sees the result it shows.
test('anyone checks a grade card online from its QR code', async ({ browser }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  const { id, code } = (
    await db.query(
      `select r.id, r.verify_code as code
         from exm.results r join exm.result_runs rr on rr.id = r.run_id join stu.enrolments e on e.id = r.enrolment_id join stu.students s on s.id = e.student_id
        where s.first_name = 'Rohan' and rr.status = 'published' order by rr.published_at desc limit 1`,
    )
  ).rows[0];
  await db.end();

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto(`/verify?number=${id}&code=${code}`);
  const result = phone.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('This grade card is genuine.');
  await expect(result).toContainText('Rohan');
  await expect(result).toContainText('Grade card, ');
  await expect(result).toContainText('SGPA');
});
