import { expect, test } from '@playwright/test';

// Runs after the grade card check stories. Rohan opens a fee receipt on his phone; it carries a QR code and check code, and a
// scholarship office given the receipt checks it online without signing in.
const rohan = { email: 'rohan.deshmukh@student.test', password: 'Rohan-studies-2026!' };

test('a fee receipt carries a check code that anyone can check online', async ({ page, browser }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/login');
  await page.getByLabel('Email').fill(rohan.email);
  await page.getByLabel('Password').fill(rohan.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/portal/);
  await page.goto('/portal/fees');
  const link = page.getByRole('link', { name: /RCT/ }).first();
  const number = (await link.innerText()).trim().split(/\s/)[0];
  await link.click();
  const check = page.getByRole('article', { name: 'Receipt' }).getByLabel('Check this receipt');
  await expect(check.getByRole('img', { name: 'QR code to check this receipt online' })).toBeVisible();
  const code = (await check.locator('.font-mono').innerText()).trim();
  expect(code).toMatch(/^[0-9A-F]{12}$/);

  const office = await browser.newPage();
  await office.goto(`/verify?number=${encodeURIComponent(number)}&code=${code}`);
  const result = office.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('This fee receipt is genuine.');
  await expect(result).toContainText('Rohan');
  await expect(result).toContainText('Amount');
  await expect(result).toContainText(number);
});
