import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { setUpShop } from './helpers.ts';

const root = new URL('../', import.meta.url);
const modelCache = new URL('node_modules/.cache/transformers/', root);
const clip = new URL('fixtures/audio/synthetic/09-telma-40-do-patta-becha.wav', root);
const toPath = (u: URL) => decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, '$1');

test('capability check: Settings shows the speech ladder and the active rung', async ({ page }) => {
  await setUpShop(page);
  await page.goto('/settings#ai');
  await expect(page.getByRole('heading', { name: 'AI on this device' })).toBeVisible();
  for (const r of ['browser-local', 'whisper', 'browser-cloud', 'typed']) await expect(page.getByTestId(`rung-${r}`)).toBeVisible();
  await expect(page.getByTestId('rung-typed')).toContainText('Always available');
  // Nothing installed and no consent in a fresh headless browser: typed commands are the rung in use.
  await expect(page.getByTestId('active-speech-rung')).toHaveText('Typed commands only');
  const stored = await page.evaluate(() => localStorage.getItem('cv.caps.v1'));
  expect(JSON.parse(stored!)).toHaveProperty('webSpeech');
});

test('voice without an engine explains how to set one up', async ({ page }) => {
  await setUpShop(page);
  await page.getByTestId('audio-upload').setInputFiles(toPath(clip));
  await expect(page.getByTestId('voice-status')).toContainText(/No speech engine/);
  await expect(page.getByTestId('voice-status').getByRole('link', { name: /AI on this device/ })).toBeVisible();
});

test('cloud recognition needs explicit consent, which is audited and can be withdrawn', async ({ page }) => {
  await setUpShop(page);
  const hasApi = await page.evaluate(() => 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
  test.skip(!hasApi, 'This Chromium build has no Web Speech API');
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Allow cloud recognition…' }).click();
  await expect(page.getByRole('dialog')).toContainText('sent to the speech service');
  await page.getByTestId('cloud-consent-accept').click();
  await expect(page.getByTestId('cloud-consent-on')).toBeVisible();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Allow cloud recognition…' })).toBeVisible();
});

test('debug page shows every stage, and the labelled phrases score with zero wrong auto-confirms', async ({ page }) => {
  await setUpShop(page);
  await page.goto('/debug');
  await page.getByTestId('debug-text').fill('Tillma 40 do Patabitja');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const view = page.getByTestId('debug-pipeline');
  await expect(view).toContainText('"patabitja" → "pata bitja"');
  await expect(view).toContainText('Telma 40');
  await expect(page.getByTestId('debug-decision')).toHaveText('write · SELL · pick');
  await expect(view).toContainText('Stage timings');

  await page.getByRole('button', { name: 'Run labelled phrases' }).click();
  await expect(page.getByTestId('debug-report')).toContainText('wrong auto-confirm 0', { timeout: 30_000 });
});

test('offline engine: download Whisper, then a spoken clip works with the network off', async ({ page, context }) => {
  test.setTimeout(300_000);
  const repoDir = new URL('onnx-community/whisper-base/', modelCache);
  test.skip(!existsSync(repoDir), 'Run `npm run eval:speech` once to cache the Whisper model locally');

  // Serve the Hugging Face files from the local cache, so the test is repeatable without the network.
  await context.route('https://huggingface.co/**', async (route) => {
    const m = /^\/(onnx-community\/whisper-[a-z]+)\/resolve\/[^/]+\/(.+)$/.exec(new URL(route.request().url()).pathname);
    const file = m ? new URL(`${m[1]}/${m[2]}`, modelCache) : null;
    if (file && existsSync(file)) await route.fulfill({ status: 200, body: readFileSync(file), headers: { 'content-type': 'application/octet-stream' } });
    else await route.fulfill({ status: 404, body: '' });
  });

  await setUpShop(page);
  await page.goto('/settings');
  await page.getByTestId('whisper-base').getByRole('button', { name: 'Download for offline use' }).click();
  await expect(page.getByTestId('whisper-base').getByRole('button', { name: 'Delete' })).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId('active-speech-rung')).toHaveText(/Offline engine/);

  // From here nothing may leave the device.
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['localhost', '127.0.0.1'].includes(u.hostname) && u.protocol.startsWith('http')) external.push(r.url());
  });
  await context.setOffline(true);
  await page.goto('/');
  await page.getByTestId('audio-upload').setInputFiles(toPath(clip));
  await expect(page.getByTestId('command-result')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('command-result')).toContainText('whisper');
  await expect(page.getByTestId('pick-list')).toContainText('Telma 40');
  expect(external).toEqual([]);
});

test('a speech check that crashed the tab last time is skipped, with a manual retry', async ({ page }) => {
  await setUpShop(page);
  const hasApi = await page.evaluate(() => 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
  test.skip(!hasApi, 'This Chromium build has no Web Speech API');
  // Simulate a crash mid-check: the guard marker is still set on the next load.
  await page.evaluate(() => localStorage.setItem('cv.caps.speechProbe', 'running'));
  await page.goto('/settings');
  await expect(page.getByTestId('speech-probe-skipped')).toBeVisible();
  await page.getByRole('button', { name: 'Check speech again' }).click();
  await expect(page.getByTestId('speech-probe-skipped')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('cv.caps.speechProbe'))).toBeNull();
});
