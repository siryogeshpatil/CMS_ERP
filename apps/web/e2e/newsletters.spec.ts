import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { MFA_FILE, OUTBOX } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs last. The alumni office writes a newsletter for all alumni and sees it will reach only
// Rohan, who agreed to be contacted. It sends it; Rohan opens the link at the foot of the email on
// his phone and stops these emails, and the office sees that he did.
test.describe.configure({ mode: 'serial' });

const COLLEGE = 'Demo Arts and Commerce College';
const SUBJECT = 'New library wing opens';

test('the office emails a newsletter to the alumni who agreed to be contacted, and Rohan stops them from the link', async ({ page, browser }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Newsletters', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alumni newsletters' })).toBeVisible();
  await page.getByLabel('Institution').selectOption({ label: COLLEGE });
  await page.getByRole('button', { name: 'New newsletter' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Subject').fill(SUBJECT);
  await editor.getByLabel('Message').fill('The new library wing opens on 1 March. Alumni are welcome to visit on Saturdays.');
  await editor.getByRole('button', { name: 'Save draft' }).click();

  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: SUBJECT })).toBeVisible();
  const reach = d.getByRole('region', { name: 'Who it reaches' });
  await expect(reach).toContainText('It will be emailed to 1 alumnus.');
  await expect(reach).toContainText('who have not agreed to be contacted');
  await d.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(d).toContainText('Emails cannot be called back once sent.');
  await d.getByRole('button', { name: 'Yes, send it' }).click();
  await expect(d).toContainText('Sending to 1 alumnus.');
  const delivery = d.getByRole('region', { name: 'Delivery' });
  await expect(async () => {
    await d.getByRole('button', { name: 'Refresh' }).click();
    await expect(delivery.getByRole('listitem', { name: 'Rohan Deshmukh' })).toContainText('Sent', { timeout: 2000 });
  }).toPass();

  const mail = readdirSync(OUTBOX)
    .filter((f) => f.includes('-email-'))
    .map((f) => readFileSync(path.join(OUTBOX, f), 'utf8'))
    .find((m) => m.includes(`Subject: ${COLLEGE}: ${SUBJECT}`)) as string;
  expect(mail).toContain('Dear Rohan Deshmukh,');
  expect(mail).toContain('Alumni are welcome to visit on Saturdays.');
  const link = /(http\S+\/unsubscribe\?token=[0-9a-f]+)/.exec(mail)?.[1] as string;
  expect(link).toBeTruthy();

  const phone = await browser.newPage();
  await phone.setViewportSize({ width: 360, height: 740 });
  await phone.goto(link);
  await expect(phone.getByRole('heading', { name: 'Stop alumni emails' })).toBeVisible();
  await phone.getByRole('button', { name: 'Stop these emails' }).click();
  await expect(phone.getByText(`Done. ${COLLEGE} will no longer email you as an alumnus.`)).toBeVisible();
  await phone.close();

  await d.getByRole('button', { name: 'Refresh' }).click();
  await expect(delivery).toContainText('1 stopped emails from it');
  await expect(delivery.getByRole('listitem', { name: 'Rohan Deshmukh' })).toContainText('Stopped these emails');
});
