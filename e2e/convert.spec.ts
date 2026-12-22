import { expect, test } from '@playwright/test';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { convertIrDocument } from '../src/convert/pipeline.ts';

/** The same pipeline the worker runs, evaluated in Node for comparison. */
async function expectedZipSha256(): Promise<string> {
  const fixture = fileURLToPath(new URL('../fixtures/demo-project.json', import.meta.url));
  const outcome = await convertIrDocument(readFileSync(fixture, 'utf8'), { demo: true });
  if (!outcome.ok) throw new Error(`reference conversion failed: ${JSON.stringify(outcome.issues)}`);
  return createHash('sha256').update(outcome.zip).digest('hex');
}

/** A header-only MFA stub: MMF2 magic, four fields, one name, one bank tag. */
function mfaStub(): Buffer {
  const name = Buffer.from('テスト', 'utf8');
  const header = Buffer.alloc(4 + 16 + 4 + name.length + 4);
  header.write('MMF2', 0, 'ascii');
  header.writeUInt32LE(5, 4);
  header.writeUInt32LE(1, 8);
  header.writeUInt32LE(290, 12);
  header.writeUInt32LE(1, 16);
  header.writeUInt32LE(name.length, 20);
  name.copy(header, 24);
  header.write('ATNF', 24 + name.length, 'ascii');
  return header;
}

test('demo conversion: ready, preview, save, no network', async ({ page }) => {
  await page.addInitScript(() => {
    // Simulate a browser without the File System Access API so the test observes
    // the documented download fallback instead of an OS file dialog.
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });

  const requests: string[] = [];
  await page.goto('/');
  await expect(page.getByTestId('phase')).toHaveText('idle');
  await expect(page.getByRole('status').first()).toContainText('準備完了');

  page.on('request', (request) => requests.push(request.url()));

  await page.getByRole('button', { name: '開発デモを実行' }).click();

  await expect(page.getByTestId('preview')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('counts')).toContainText('1 場面');
  await expect(page.getByTestId('issues')).toContainText('I_UNCHECKED_IN_GODOT');
  await expect(page.getByText('Godot 動作未確認').first()).toBeVisible();

  const preview = await page.getByTestId('preview').evaluate((element) => {
    const image = element as HTMLImageElement;
    return { width: image.naturalWidth, height: image.naturalHeight };
  });
  expect(preview).toEqual({ width: 320, height: 240 });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('save').click(),
  ]);
  const path = await download.path();
  expect(path).not.toBeNull();
  const bytes = new Uint8Array(readFileSync(path as string));

  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  const allEntries = await reader.getEntries();
  const names = allEntries.map((entry) => entry.filename).sort();
  const project = allEntries.find((entry) => entry.filename === 'game/project.godot');
  if (project === undefined || !('getData' in project)) throw new Error('project.godot missing from the ZIP');
  const projectText = new TextDecoder().decode(await project.getData(new Uint8ArrayWriter()));
  await reader.close();

  expect(names).toEqual([
    'README-ja.md',
    'game/assets/images/a_0001.png',
    'game/frames/f_0002.tscn',
    'game/main.tscn',
    'game/objects/o_0001.tscn',
    'game/project.godot',
    'report/issues.json',
    'report/items.json',
    'report/source-map.json',
    'report/summary.md',
  ]);
  // The same input must produce the same archive in Node and in the browser.
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(await expectedZipSha256());
  expect(projectText).toContain('config_version=5');
  expect(projectText).toContain('renderer/rendering_method="gl_compatibility"');

  // The design requires zero network traffic from ready to save.
  expect(requests.filter((url) => !url.startsWith('blob:'))).toEqual([]);
});

test('a real MFA is identified, reported and refused', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('phase')).toHaveText('idle');

  await page.setInputFiles('#mfa-file', {
    name: 'sample.mfa',
    mimeType: 'application/octet-stream',
    buffer: mfaStub(),
  });

  await expect(page.getByTestId('profile')).toContainText('mfaBuild=5', { timeout: 15000 });
  await expect(page.getByTestId('profile')).toContainText('buildVersion=290');
  await expect(page.getByTestId('issues')).toContainText('E_PROFILE_UNVERIFIED');
  await expect(page.getByTestId('save')).toHaveCount(0);
});

test('the language toggle switches the interface', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('phase')).toHaveText('idle');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fusion 2.5 → Godot 4 変換');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fusion 2.5 to Godot 4 converter');
  await expect(page.getByRole('button', { name: 'Run the developer demo' })).toBeVisible();
});
const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "worker-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

test('the app runs under the production CSP from public/_headers', async ({ page }) => {
  const cspViolations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) cspViolations.push(message.text());
  });

  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'content-security-policy': PRODUCTION_CSP,
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  await page.goto('/');
  await expect(page.getByTestId('phase')).toHaveText('idle');
  await page.getByRole('button', { name: '開発デモを実行' }).click();
  await expect(page.getByTestId('preview')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('save')).toBeVisible();
  expect(cspViolations).toEqual([]);
});

test('self-heals to the main thread when the worker cannot load', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  // Simulate a deployment or CSP problem that prevents the worker chunk from loading.
  await page.route(/convert\.worker-.*\.js$/, (route) => route.abort());

  await page.goto('/');
  await expect(page.getByTestId('runner-kind')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('phase')).toHaveText('idle');

  await page.getByRole('button', { name: '開発デモを実行' }).click();
  await expect(page.getByTestId('preview')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('save')).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('save').click(),
  ]);
  expect(await download.path()).not.toBeNull();
});

test('shows a diagnostic panel instead of a blank page when the app bundle fails', async ({ page }) => {
  // The watchdog lives in public/ and must survive the application chunk failing.
  await page.route(/\/assets\/index-.*\.js$/, (route) => route.abort());
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);

  const panel = page.locator('#boot-guard');
  await expect(panel).toBeVisible({ timeout: 15000 });
  await expect(panel).toContainText('アプリを起動できませんでした');
  await expect(panel).toContainText('dist');
  await expect(panel.getByRole('button', { name: /再読み込み/ })).toBeVisible();
});
