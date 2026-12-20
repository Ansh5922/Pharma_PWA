import { expect, type Page } from '@playwright/test';

export const OWNER_PIN = '2580';

/** First-run setup through the UI. Leaves the owner signed in on the home screen. */
export async function setUpShop(page: Page, opts: { demo?: boolean } = {}): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up ChemistVoice' })).toBeVisible();
  await page.getByLabel('Shop name').fill('Asha Medical');
  await page.getByLabel('Owner name').fill('Asha');
  await page.getByLabel('Owner PIN (4–6 digits)').fill(OWNER_PIN);
  await page.getByLabel('Repeat PIN').fill(OWNER_PIN);
  const demo = page.getByLabel(/Load demo stock/);
  if (opts.demo === false) await demo.uncheck();
  else await demo.check();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
}

export async function signIn(page: Page, pin = OWNER_PIN): Promise<void> {
  await page.getByLabel('PIN').fill(pin);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('current-user')).toBeVisible();
}
