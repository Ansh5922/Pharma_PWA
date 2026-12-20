import { expect, test, type Page } from '@playwright/test';
import { setUpShop } from './helpers.ts';

/** Exact stock in base units (tablets), read from the product page. */
async function stockOf(page: Page, name: string): Promise<number> {
  await page.goto('/inventory');
  await page.getByRole('searchbox', { name: 'Search products' }).fill(name);
  await page.getByRole('link', { name, exact: true }).click();
  return Number(await page.getByTestId('product-stock').getAttribute('data-base-stock'));
}

test('keyboard-only bill: find, quantity, unit, payment, save', async ({ page }) => {
  await setUpShop(page);
  await page.keyboard.press('Alt+Shift+B');
  await expect(page.getByRole('heading', { name: 'New bill' })).toBeVisible();

  // Search has focus; type, Enter adds the first match and focuses its quantity.
  await page.keyboard.type('combiflam');
  await expect(page.getByRole('option').first()).toContainText('Combiflam');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter'); // back to search
  await page.keyboard.type('dolo 650');
  await expect(page.getByRole('option').first()).toContainText('Dolo 650');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('5');
  await page.keyboard.press('Tab'); // unit select
  await page.keyboard.press('Home'); // first unit = tablet (loose)
  await page.keyboard.press('Alt+U'); // UPI

  await expect(page.getByTestId('bill-line')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /UPI/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Save bill (F2)' })).toBeEnabled();
  const total = await page.getByTestId('bill-total').textContent();
  await page.keyboard.press('F2');

  await expect(page.getByTestId('bill-no')).toContainText('Bill CV-');
  await expect(page.getByTestId('bill-view-total')).toHaveText(total!);
  await expect(page.getByText('5 tablets')).toBeVisible();
  await expect(page.getByText('1 strip', { exact: true })).toBeVisible();
});

test('quick sale of 2 loose tablets drops stock by exactly 2, and undo restores it', async ({ page }) => {
  await setUpShop(page);
  const before = await stockOf(page, 'Dolo 650');
  expect(before).toBeGreaterThan(2);

  await page.goto('/quick-sale');
  await page.getByRole('combobox', { name: 'Find medicine' }).fill('dolo 650');
  await page.getByRole('option').first().click();
  await page.getByLabel(/Quantity of Dolo 650/).fill('2');
  await page.getByLabel(/Unit of Dolo 650/).selectOption('tablet');
  await expect(page.getByTestId('quick-stock-after')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm quick sale' }).click();
  await expect(page.getByText(/Quick sale saved/)).toBeVisible();

  expect(await stockOf(page, 'Dolo 650')).toBe(before - 2);

  await page.goto('/');
  await expect(page.getByTestId('recent-op').first()).toContainText('Quick sale: 2 tablets Dolo 650');
  await page.getByTestId('recent-op').first().getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText(/Undone \(1 stock movement reversed\)|Undone \(\d+ stock movements reversed\)/)).toBeVisible();
  expect(await stockOf(page, 'Dolo 650')).toBe(before);
});

test('purchase entry adds a batch; khata records udhar and payment', async ({ page }) => {
  await setUpShop(page, { demo: false });
  await page.goto('/purchases/new');
  await page.getByLabel('Supplier', { exact: true }).fill('Test Pharma');
  await page.getByLabel('Invoice no.').fill('TP-1');
  await page.getByRole('combobox', { name: 'Add item' }).fill('combiflam');
  await page.getByRole('option').first().click();
  await page.getByLabel(/Batch for Combiflam/).fill('cb123');
  await page.getByLabel(/Expiry for Combiflam/).fill('08/28');
  await page.getByLabel(/^Quantity for Combiflam/).fill('10');
  await page.getByLabel(/Rate for Combiflam/).fill('20');
  await page.getByLabel(/MRP for Combiflam/).fill('42.50');
  await page.getByLabel(/Invoice total/).fill('210');
  await page.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByText(/Purchase saved/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'TP-1' })).toBeVisible();

  // Udhar bill → customer owes the total.
  await page.goto('/bill');
  await expect(page.getByRole('combobox', { name: 'Find medicine' })).toBeFocused();
  await page.keyboard.type('combiflam');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-line')).toHaveCount(1);
  await page.getByLabel('Customer (optional; required for udhar)').fill('Ramesh');
  await page.keyboard.press('Alt+R');
  await page.keyboard.press('F2');
  await expect(page.getByTestId('bill-no')).toBeVisible();
  await page.goto('/khata');
  await page.getByRole('button', { name: /Ramesh/ }).click();
  await expect(page.getByTestId('khata-balance')).toHaveText('₹43.00');
  await page.getByLabel('Payment received ₹').fill('40');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('khata-balance')).toHaveText('₹3.00');
});

test('app loads offline after the first visit', async ({ page, context }) => {
  await setUpShop(page, { demo: false });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload(); // now controlled by the service worker
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await page.goto('/inventory'); // deep link served by the navigation fallback
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();
  await expect(page.getByText('300 products')).toBeVisible();
  await context.setOffline(false);
});
