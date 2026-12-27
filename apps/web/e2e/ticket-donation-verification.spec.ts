import { expect, test } from '@playwright/test';
import pg from 'pg';

// Runs after the receipt check stories. An invigilator scans a hall ticket issued in the exam session stories, and a donor's
// employer scans Rohan's donation receipt from the alumni stories, both on a phone without
// signing in.
test('anyone checks a hall ticket and a donation receipt online', async ({ browser }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  const ticket = (
    await db.query(
      `select t.number, t.verify_code as code from exm.hall_tickets t join exm.exam_sessions s on s.id = t.session_id
        where s.status = 'published' and t.status = 'issued' order by s.published_at limit 1`,
    )
  ).rows[0];
  const gift = (
    await db.query(
      `select c.receipt_no as number, c.verify_code as code from alu.contributions c join alu.alumni a on a.id = c.alumni_id join stu.students s on s.id = a.student_id
        where s.first_name = 'Rohan' and c.status = 'received' and c.kind = 'monetary' order by c.received_on limit 1`,
    )
  ).rows[0];
  await db.end();

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto(`/verify?number=${encodeURIComponent(ticket.number)}&code=${ticket.code}`);
  const result = phone.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('This hall ticket is genuine.');
  await expect(result).toContainText('Hall ticket, ');
  await expect(result).toContainText('Issued');

  await phone.goto(`/verify?number=${encodeURIComponent(gift.number)}&code=${gift.code}`);
  await expect(result).toContainText('This donation receipt is genuine.');
  await expect(result).toContainText('Rohan');
  await expect(result).toContainText('Amount');
});
