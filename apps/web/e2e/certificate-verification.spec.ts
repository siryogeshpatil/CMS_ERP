import { expect, test } from '@playwright/test';
import pg from 'pg';

// Runs after the certificate stories. An employer holding Tanvi's character certificate, issued in the certificate
// stories, scans its QR code on a phone without signing in and sees that it is genuine; a
// mistyped check code shows nothing.
test('anyone checks a certificate online with its number and check code', async ({ browser }) => {
  const db = new pg.Client({ connectionString: 'postgres://ucmaqs_owner:ucmaqs_owner_dev@localhost:5432/ucmaqs_e2e' });
  await db.connect();
  const { number, code } = (
    await db.query(`select c.number, c.verify_code as code from stu.certificates c where c.title = 'Character certificate' order by c.created_at desc limit 1`)
  ).rows[0];
  await db.end();

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto(`/verify?number=${encodeURIComponent(number)}&code=${code}`);
  const result = phone.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('This certificate is genuine.');
  await expect(result).toContainText('Tanvi');
  await expect(result).toContainText('Demo Arts and Commerce College');
  await expect(result).toContainText(number);

  await phone.getByLabel('Check code').fill('000000000000');
  await phone.getByRole('button', { name: 'Check' }).click();
  await expect(phone.getByText('Check the reference number and the check code printed beside the QR code.')).toBeVisible();
  await expect(result).toHaveCount(0);
});
