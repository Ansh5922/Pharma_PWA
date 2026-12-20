import { expect, test } from '@playwright/test';
import { setUpShop, signIn } from './helpers.ts';

test('first run: set up, data survives a reload, audit chain verifies', async ({ page }) => {
  await setUpShop(page);
  await expect(page.getByTestId('product-count')).toHaveText('300');
  await expect(page.getByTestId('current-user')).toContainText('Asha');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.getByTestId('product-count')).toHaveText('300');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByTestId('verify-chain').click();
  await expect(page.getByTestId('chain-result')).toContainText('Audit chain verified');
  await expect(page.getByText('Stock totals match the movement history')).toBeVisible();
});

test('a second tab is read-only, and takes over when the first tab closes', async ({ page, context }) => {
  await setUpShop(page, { demo: false });

  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByTestId('read-only-banner')).toBeVisible();
  // Reads still work in the read-only tab (served by the main tab).
  await expect(second.getByRole('heading', { name: 'Asha Medical' })).toBeVisible();

  await page.close();
  await expect(second.getByTestId('read-only-banner')).toBeHidden({ timeout: 15_000 });
});

test('"Use this tab instead" moves the database to the read-only tab', async ({ page, context }) => {
  await setUpShop(page, { demo: false });
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByTestId('read-only-banner')).toBeVisible();

  await second.getByRole('button', { name: 'Use this tab instead' }).click();
  await expect(second.getByTestId('read-only-banner')).toBeHidden({ timeout: 15_000 });
  await expect(page.getByTestId('read-only-banner')).toBeVisible();

  // Signed-in users are per tab: the new main tab asks for a PIN (checked by its own database now).
  await signIn(second);
  await second.getByRole('link', { name: 'Settings' }).click();
  await second.getByTestId('verify-chain').click();
  await expect(second.getByTestId('chain-result')).toContainText('Audit chain verified');
});
