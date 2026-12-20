import { expect, test, type Page } from '@playwright/test';
import { setUpShop } from './helpers.ts';

async function stockOf(page: Page, name: string): Promise<number> {
  await page.goto('/inventory');
  await page.getByRole('searchbox', { name: 'Search products' }).fill(name);
  await page.getByRole('link', { name, exact: true }).click();
  return Number(await page.getByTestId('product-stock').getAttribute('data-base-stock'));
}

async function command(page: Page, text: string) {
  const box = page.getByTestId('command-input');
  await box.fill(text);
  await box.press('Enter');
  await expect(page.getByTestId('command-result')).toBeVisible();
}

test('typed command sells 2 loose tablets: auto-confirm after 4 s, stock drops by exactly 2, undo restores', async ({ page }) => {
  await setUpShop(page);
  const before = await stockOf(page, 'Combiflam 400 mg + 325 mg');

  await command(page, 'combiflam 2 goli becha');
  const card = page.getByTestId('confirm-card');
  await expect(card.getByTestId('confirm-name')).toContainText('Combiflam');
  await expect(card).toContainText('400 mg + 325 mg');
  await expect(card).toContainText('tablet');
  await expect(card.getByTestId('confirm-after')).toHaveAttribute('data-after', String(before - 2));
  await expect(page.getByTestId('auto-countdown')).toBeVisible();
  // Nothing is written during the countdown.
  await expect(page.getByText(/Sold 2 tablets of Combiflam/)).toBeVisible({ timeout: 7000 });
  expect(await stockOf(page, 'Combiflam 400 mg + 325 mg')).toBe(before - 2);

  // Undo by command writes a reversing movement.
  await command(page, 'pichla wala cancel karo');
  await expect(page.getByTestId('undo-card')).toContainText('Combiflam');
  await page.getByTestId('undo-confirm').click();
  await expect(page.getByText(/Undone \(1 stock movement reversed\)/)).toBeVisible();
  expect(await stockOf(page, 'Combiflam 400 mg + 325 mg')).toBe(before);
});

test('Esc during the auto-confirm countdown cancels without writing', async ({ page }) => {
  await setUpShop(page);
  const before = await stockOf(page, 'Combiflam 400 mg + 325 mg');
  await command(page, 'Combiflam 1 patta de diya');
  await expect(page.getByTestId('auto-countdown')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('command-result')).toHaveCount(0);
  await page.waitForTimeout(4500);
  expect(await stockOf(page, 'Combiflam 400 mg + 325 mg')).toBe(before);
});

test('unclear name shows the pick list; picking another product teaches the name', async ({ page }) => {
  await setUpShop(page);
  await command(page, 'crocin 2 patta becha');
  await expect(page.getByTestId('pick-list')).toBeVisible();
  await expect(page.getByTestId('auto-countdown')).toHaveCount(0);
  const options = page.getByTestId('pick-option');
  expect(await options.count()).toBeGreaterThan(1);
  await expect(page.getByTestId('pick-why')).toContainText(/Similar names|too close/);

  // Keyboard: "2" picks the second option, which shows the full confirmation card.
  const second = (await options.nth(1).textContent())!;
  await page.keyboard.press('2');
  const card = page.getByTestId('confirm-card');
  await expect(card).toBeVisible();
  const name = (await card.getByTestId('confirm-name').textContent())!;
  expect(second).toContain(name);
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Sold \d+ tablets of Crocin/)).toBeVisible();
  await expect(page.getByText(/Learned: "crocin"/)).toBeVisible();

  // Next time the taught name wins outright.
  await page.goto('/teach');
  await expect(page.getByTestId('alias-row').first()).toContainText('crocin');
  await expect(page.getByTestId('alias-row').first()).toContainText(name);
});

test('add-stock command never writes: it opens purchase entry with the product and quantity filled in', async ({ page }) => {
  await setUpShop(page);
  await command(page, 'Dolo 650 das patta add karo');
  await expect(page.getByTestId('pick-list')).toBeVisible();
  await page.keyboard.press('1');
  await expect(page.getByTestId('confirm-card')).toContainText('Dolo 650');
  await page.getByTestId('confirm-button').click();
  await expect(page).toHaveURL(/\/purchases\/new/);
  await expect(page.getByLabel(/^Quantity for Dolo 650/)).toHaveValue('10');
  await expect(page.getByLabel(/^Unit for Dolo 650/)).toHaveValue('strip');
  await expect(page.getByLabel(/^Batch for Dolo 650/)).toHaveValue('');
});

test('read commands answer without a confirmation', async ({ page }) => {
  await setUpShop(page);
  await command(page, 'Pan 40 kitna hai');
  await expect(page.getByTestId('read-answer')).toContainText('Pan 40');
  await expect(page.getByTestId('confirm-card')).toHaveCount(0);
  await command(page, 'paracetamol wali dawa dikhao');
  await expect(page.getByTestId('read-answer')).toContainText('Dolo 650');
});

test('in the bill screen a command adds a line instead of selling', async ({ page }) => {
  await setUpShop(page);
  await page.goto('/bill');
  await command(page, 'dolo 650 5 goli');
  await expect(page.getByTestId('pick-list')).toBeVisible();
  await page.keyboard.press('1');
  await expect(page.getByTestId('confirm-card')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bill-line')).toHaveCount(1);
  await expect(page.getByTestId('bill-line')).toContainText('Dolo 650');
});
