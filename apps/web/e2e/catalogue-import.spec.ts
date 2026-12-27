import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { type Cell, readXlsx, writeWorkbook } from '../../api/src/imp/xlsx';
import { MFA_FILE } from '../playwright.config';
import { E2E, signIn } from './fixtures';

// Runs after the library labels story. The library imports two copies of a new book and one more copy of Wings of Fire (catalogued
// in the library story) from Excel, and finds them in the catalogue.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('the library imports its catalogue from Excel', async ({ page }) => {
  await signIn(page, E2E.admin.email, E2E.admin.password, readFileSync(MFA_FILE, 'utf8').trim());
  await nav(page).getByRole('link', { name: 'Catalogue' }).click();
  await page.getByLabel('Institution').selectOption({ label: 'Demo Arts and Commerce College' });
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('heading', { name: 'Import the catalogue from Excel' })).toBeVisible();
  const download = page.waitForEvent('download');
  await d.getByRole('link', { name: 'Download the template' }).click();
  const wb = readXlsx(readFileSync(await (await download).path()));
  const head = wb.sheets[0].rows[0];
  const row = (x: Record<string, Cell>) => head.map((h) => x[String(h)] ?? null);
  const rows = [
    head,
    row({ 'Accession No': 'BK-0101', Title: 'The Discovery of India', Authors: 'Jawaharlal Nehru', Publisher: 'Penguin', 'Call Number': '954 NEH', Shelf: 'H1', Price: 499 }),
    row({ 'Accession No': 'BK-0102', Title: 'The Discovery of India', Authors: 'Jawaharlal Nehru', Shelf: 'H1' }),
    row({ 'Accession No': 'BK-0103', Title: 'Wings of Fire', ISBN: '978-81-7371-146-6', Source: 'Donation' }),
  ];
  const file = path.join(tmpdir(), `${Date.now()}-catalogue.xlsx`);
  writeFileSync(file, writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Catalogue' ? rows : s.rows }))));
  await d.getByLabel('Filled-in template').setInputFiles({ name: 'catalogue.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: readFileSync(file) });
  await d.getByRole('button', { name: 'Check file' }).click();
  await expect(d.getByText('catalogue.xlsx: 3 rows, no problems, 1 warning.')).toBeVisible();
  await expect(d.getByText('"Wings of Fire" is already in the catalogue: the copies are added to it')).toBeVisible();
  await d.getByRole('button', { name: 'Import 3 rows' }).click();
  await expect(d.getByText('Imported 3 rows from catalogue.xlsx.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();

  await page.getByLabel('Search').fill('Discovery of India');
  await page.getByRole('link', { name: 'The Discovery of India' }).click();
  await expect(page.getByRole('row', { name: 'BK-0101' })).toContainText('On the shelf');
  await expect(page.getByRole('row', { name: 'BK-0102' })).toBeVisible();
  await nav(page).getByRole('link', { name: 'Catalogue' }).click();
  await page.getByLabel('Search').fill('BK-0103');
  await page.getByRole('link', { name: 'Wings of Fire' }).click();
  await expect(page.getByRole('row', { name: 'BK-0001' })).toBeVisible();
  await expect(page.getByRole('row', { name: 'BK-0103' })).toBeVisible();
});
