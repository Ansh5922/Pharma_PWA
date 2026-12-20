import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { ean13, ean13Png } from './barcode-image.ts';
import { setUpShop, signIn } from './helpers.ts';

async function stockOf(page: Page, name: string): Promise<number> {
  await page.goto('/inventory');
  await page.getByRole('searchbox', { name: 'Search products' }).fill(name);
  await page.getByRole('link', { name, exact: true }).click();
  return Number(await page.getByTestId('product-stock').getAttribute('data-base-stock'));
}

test('invoice photo (skewed) → review → Save: stock added, photo kept as evidence', async ({ page }) => {
  test.setTimeout(180_000);
  await setUpShop(page);
  const before = await stockOf(page, 'Dolo 650');

  await page.goto('/purchases/new');
  await page.getByTestId('invoice-photo').setInputFiles('fixtures/invoices/inv-01-skewed.jpg');
  await expect(page.getByTestId('ocr-progress')).toBeVisible();
  await expect(page.getByTestId('purchase-row')).toHaveCount(5, { timeout: 120_000 });
  await expect(page.getByLabel('Supplier', { exact: true })).toHaveValue('SHARMA PHARMA DISTRIBUTORS');
  await expect(page.getByLabel('Invoice no.')).toHaveValue('SPD/26/4471');
  await expect(page.getByLabel('Invoice date')).toHaveValue('2026-11-14');
  await expect(page.getByLabel(/Invoice total/)).toHaveValue('5350.00');
  await expect(page.getByTestId('ocr-notes')).toContainText('tilted');
  // Every row passed the checks (arithmetic, expiry, batch, product match).
  for (const row of await page.getByTestId('purchase-row').all()) await expect(row).toHaveAttribute('data-status', 'ok');
  await expect(page.getByTestId('purchase-summary')).toContainText('all rows pass the checks');

  await expect(page.getByLabel('Supplier GSTIN')).toHaveValue('27AAKFS4321M1ZV');
  await page.getByRole('button', { name: 'Save purchase' }).click();

  await expect(page).toHaveURL(/\/purchases$/);
  const saved = page.getByTestId('purchase-list-row').filter({ hasText: 'SPD/26/4471' });
  await expect(saved).toContainText('photo');
  await saved.getByRole('button', { name: 'Photo' }).click();
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
  await page.keyboard.press('Escape');

  // 20 strips × 15 tablets.
  expect(await stockOf(page, 'Dolo 650')).toBe(before + 300);
});

test('invoice with a misread GSTIN, a wrong row amount and an expired batch: flagged, nothing saves until fixed', async ({ page }) => {
  test.setTimeout(180_000);
  await setUpShop(page);
  await page.goto('/purchases/new');
  await page.getByTestId('invoice-photo').setInputFiles('fixtures/invoices/inv-05-clean.png');
  await expect(page.getByTestId('purchase-row')).toHaveCount(6, { timeout: 120_000 });
  const red = page.locator('[data-testid="purchase-row"][data-status="error"]');
  await expect(red).toHaveCount(2);
  await expect(red.nth(0)).toContainText('Qty × rate = 241.00');
  await expect(red.nth(1)).toContainText('Already expired');

  // The last GSTIN character ("I") is read as "1": the check digit catches it.
  await expect(page.getByText('Check digit does not match')).toBeVisible();
  const save = page.getByRole('button', { name: 'Save purchase' });
  await save.click();
  await expect(page.getByRole('alert')).toContainText('GSTIN');
  await page.getByLabel('Supplier GSTIN').fill('09AAHFK3344D1ZI');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Fix the 2 red rows');
  await expect(page).toHaveURL(/\/purchases\/new/);

  // The user corrects the rows against the paper; then it saves.
  await page.getByLabel('Printed amount for Dolo 650').fill('241.00');
  await page.getByLabel('Expiry for Pan 40').fill('08/28');
  await expect(red).toHaveCount(0);
  await save.click();
  await expect(page).toHaveURL(/\/purchases$/);
  await expect(page.getByTestId('purchase-list-row').filter({ hasText: 'KDH/7731' })).toBeVisible();
});

test('backup → clear all data → restore on the setup screen → stock and audit chain verify', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('dialog', (d) => void d.accept());
  await setUpShop(page);
  // Make a change that must survive: a typed quick sale of 2 tablets.
  const box = page.getByTestId('command-input');
  await box.fill('combiflam 2 goli becha');
  await box.press('Enter');
  await expect(page.getByText(/Sold 2 tablets of Combiflam/)).toBeVisible({ timeout: 8000 });
  const stock = await stockOf(page, 'Combiflam 400 mg + 325 mg');

  await page.goto('/settings#backup');
  await page.getByLabel('Backup passphrase').fill('correct horse 42');
  await page.getByLabel('Repeat passphrase').fill('correct horse 42');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Back up now' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^chemistvoice-Asha-Medical-.*\.cvbackup$/);
  const file = test.info().outputPath('shop.cvbackup');
  await download.saveAs(file);
  await expect(page.getByTestId('last-backup')).toContainText('Last backup');

  await page.getByRole('button', { name: 'Clear all data…' }).click();
  await page.getByLabel('Type DELETE to confirm').fill('DELETE');
  await page.getByRole('button', { name: 'Clear all data', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Set up ChemistVoice' })).toBeVisible();

  await page.getByText('Moving from another device?').click();
  await page.getByLabel('Backup file').setInputFiles(file);
  await page.getByLabel('Passphrase').fill('wrong passphrase');
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('alert')).toContainText('Wrong passphrase');
  await page.getByLabel('Passphrase').fill('correct horse 42');
  await page.getByRole('button', { name: 'Restore' }).click();

  await expect(page.getByRole('group', { name: 'Who is using the app?' })).toBeVisible();
  await expect(page.getByText(/restored and verified/)).toBeVisible();
  await signIn(page);
  expect(await stockOf(page, 'Combiflam 400 mg + 325 mg')).toBe(stock);
  await page.goto('/audit');
  await page.getByTestId('audit-verify').click();
  await expect(page.getByTestId('audit-chain-result')).toContainText('Audit chain verified');
  // The restore itself is recorded in the chain.
  await page.getByLabel('Contains text').fill('restored_audit_head');
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(page.getByTestId('audit-row')).toHaveCount(1);
});

test('barcode: assign by scanning a photo of the carton, then scanning it in billing adds the product', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const code = ean13('890123456789');
  const helper = await browser.newPage();
  const png = await ean13Png(helper, code);
  await helper.close();
  const file = test.info().outputPath('carton.png');
  writeFileSync(file, png);

  await setUpShop(page);
  await page.goto('/inventory');
  await page.getByRole('searchbox', { name: 'Search products' }).fill('Pan 40');
  await page.getByRole('link', { name: 'Pan 40', exact: true }).click();
  await page.getByRole('button', { name: 'Edit product' }).click();
  await page.getByRole('button', { name: 'Scan barcode with camera or photo' }).click();
  await page.getByTestId('barcode-photo').setInputFiles(file);
  await expect(page.getByLabel('Barcode', { exact: true })).toHaveValue(code, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByText(/Barcode 8901234567/)).toBeVisible();

  // Billing: the scan finds the product by its barcode.
  await page.goto('/bill');
  await page.getByRole('button', { name: 'Scan barcode with camera or photo' }).first().click();
  await page.getByTestId('barcode-photo').setInputFiles(file);
  await expect(page.getByTestId('bill-line').filter({ hasText: 'Pan 40' })).toBeVisible({ timeout: 30_000 });
});
