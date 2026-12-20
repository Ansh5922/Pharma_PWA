import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { setUpShop } from './helpers.ts';

async function openProduct(page: Page, name: string): Promise<number> {
  await page.goto('/inventory');
  await page.getByRole('searchbox', { name: 'Search products' }).fill(name);
  await page.getByRole('link', { name, exact: true }).click();
  return Number(await page.getByTestId('product-stock').getAttribute('data-base-stock'));
}

test('customer return puts stock back, shows on the bill, and appears in the product timeline', async ({ page }) => {
  await setUpShop(page);
  const before = await openProduct(page, 'Dolo 650');

  await page.goto('/');
  await page.getByRole('main').getByRole('link', { name: 'New bill' }).click();
  await expect(page.getByRole('heading', { name: 'New bill' })).toBeVisible();
  await page.keyboard.type('dolo 650');
  await expect(page.getByRole('option').first()).toContainText('Dolo 650');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('5');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Home'); // tablets
  await page.keyboard.press('F2');
  await expect(page.getByTestId('bill-no')).toContainText('Bill CV-');

  await page.getByRole('button', { name: 'Return items' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Return quantity for Dolo 650').fill('9');
  await dialog.getByRole('button', { name: 'Save return' }).click();
  await expect(dialog.getByRole('alert')).toContainText('whole number from 1 to 5');
  await dialog.getByLabel('Return quantity for Dolo 650').fill('2');
  await dialog.getByRole('button', { name: 'Save return' }).click();
  await expect(page.getByText(/Return saved: stock back on the shelf/)).toBeVisible();
  await expect(page.getByTestId('returned-note')).toHaveText('2 returned');

  expect(await openProduct(page, 'Dolo 650')).toBe(before - 3);
  const history = page.getByTestId('history-table');
  await expect(history.getByTestId('history-row').first()).toContainText(/return/i);
  await expect(history.getByTestId('history-row').first()).toContainText('+2');
});

test('audit log filters by action and text, exports CSV, and verifies the chain', async ({ page }) => {
  await setUpShop(page);
  await page.goto('/audit');
  await expect(page.getByTestId('audit-row').first()).toBeVisible();
  const all = await page.getByTestId('audit-row').count();

  await page.getByLabel('Action starts with').fill('user.');
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(async () => {
    const n = await page.getByTestId('audit-row').count();
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(all);
  }).toPass();
  for (const row of await page.getByTestId('audit-row').all()) await expect(row).toContainText('user.');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  const file = await (await download).path();
  const csv = readFileSync(file, 'utf8');
  expect(csv.startsWith('\uFEFF')).toBe(true);
  const lines = csv.trim().split('\r\n');
  expect(lines.length - 1).toBe(await page.getByTestId('audit-row').count());
  expect(lines.slice(1).every((l) => l.includes('user.'))).toBe(true);

  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page.getByTestId('audit-row')).toHaveCount(all);

  await page.getByTestId('audit-verify').click();
  await expect(page.getByTestId('audit-chain-result')).toContainText('Audit chain verified');
});

test('AI settings show the active rung for each task and the optional downloads are off by default', async ({ page }) => {
  await setUpShop(page);
  await page.goto('/settings');
  await expect(page.getByTestId('active-llm-rung')).not.toBeEmpty();
  await expect(page.getByTestId('active-ocr-rung')).toContainText(/Tesseract/i);
  await expect(page.getByTestId('ocr-status')).toBeVisible();
  const llm = page.getByTestId('llm-block');
  await expect(llm).toBeVisible();
  // The local WebGPU model is opt-in: nothing is downloaded until the user asks.
  const local = llm.getByRole('checkbox').first();
  await expect(local).not.toBeChecked();
});
