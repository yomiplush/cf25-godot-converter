import { expect, test } from '@playwright/test';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { convertIrDocument } from '../src/convert/pipeline.ts';
import { buildSyntheticMfu2 } from '../src/profiles/synthetic-mfu2.ts';

declare global {
  interface Window {
    __retryProbe?: {
      readonly starts: readonly {
        readonly byteLength: number;
        readonly bytes: readonly number[];
        readonly posted: boolean;
        readonly error: string | null;
      }[];
      failed: number;
    };
  }
}

/** The same pipeline the worker runs, evaluated in Node for comparison. */
async function expectedZipSha256(): Promise<string> {
  const fixture = fileURLToPath(new URL('../fixtures/demo-project.json', import.meta.url));
  const outcome = await convertIrDocument(readFileSync(fixture, 'utf8'), { demo: true });
  if (!outcome.ok) throw new Error(`reference conversion failed: ${JSON.stringify(outcome.issues)}`);
  return createHash('sha256').update(outcome.zip).digest('hex');
}

/** A synthetic MFU2 container; not a real Fusion file (see docs/formats/mfu2.md). */
function mfaStub(): Buffer {
  return Buffer.from(
    buildSyntheticMfu2({
      name: 'E2E プロジェクト',
      frames: [
        {
          name: 'ステージ 1',
          width: 320,
          height: 240,
          background: [24, 28, 36, 255] as const,
          layers: [
            { name: '背景と個体', flags: 0x01, scroll: [1, 1] as const },
            { name: 'UI', flags: 0x01, scroll: [0, 0] as const },
          ],
          // Raw event area: enough for the reader to preserve it and warn that
          // it is not executed.
          eventsBytes: new Uint8Array([0, 0, 0, 0]),
        },
      ],
    }),
  );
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

test('an MFU2 project is read, inventoried and converted partially', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.goto('/');
  await expect(page.getByTestId('phase')).toHaveText('idle');

  await page.setInputFiles('#mfa-file', {
    name: 'sample.mfa',
    mimeType: 'application/octet-stream',
    buffer: mfaStub(),
  });

  await expect(page.getByTestId('counts')).toContainText('1 場面', { timeout: 20000 });
  await expect(page.getByTestId('profile')).toContainText('editor=3.296');
  await expect(page.getByTestId('partial')).toBeVisible();
  await expect(page.getByTestId('save')).toBeVisible();
  await expect(page.getByTestId('issues')).toContainText('W_EVENTS_NOT_EXECUTED');
});

test('retrying a failed MFA job reuses the original bytes', async ({ page }) => {
  await page.addInitScript(() => {
    const probe = {
      starts: [] as { byteLength: number; bytes: number[]; posted: boolean; error: string | null }[],
      failed: 0,
    };
    window.__retryProbe = probe;

    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', (event) => {
          if (event.data?.type === 'failed') probe.failed += 1;
        });
      }

      override postMessage(
        message: unknown,
        transfer?: Transferable[] | StructuredSerializeOptions,
      ): void {
        const data = message as {
          type?: string;
          input?: { kind?: string; bytes?: ArrayBuffer };
        } | null;
        const input = data?.type === 'start' ? data.input : undefined;
        if (input?.kind !== 'mfa' || input.bytes === undefined) {
          if (transfer === undefined) super.postMessage(message);
          else super.postMessage(message, transfer as Transferable[]);
          return;
        }
        const bytes = input.bytes;
        const record = {
          byteLength: bytes.byteLength,
          bytes: [...new Uint8Array(bytes)],
          posted: false,
          error: null as string | null,
        };
        probe.starts.push(record);
        try {
          if (transfer === undefined) super.postMessage(message);
          else super.postMessage(message, transfer as Transferable[]);
          record.posted = true;
        } catch (error) {
          record.error = error instanceof Error ? error.message : String(error);
          throw error;
        }
      }
    };
  });

  await page.goto('/');
  await expect(page.getByTestId('phase')).toHaveText('idle');

  const bogus = Buffer.from('this is not a Fusion project');
  await page.setInputFiles('#mfa-file', {
    name: 'broken.mfa',
    mimeType: 'application/octet-stream',
    buffer: bogus,
  });
  await expect(page.getByTestId('phase')).toHaveText('failed');
  await expect(page.getByTestId('issues')).toContainText('E_PROFILE_UNKNOWN');

  await page.getByTestId('retry').click();

  await expect.poll(async () => page.evaluate(() => window.__retryProbe?.starts.length ?? 0)).toBe(2);
  expect(await page.evaluate(() => window.__retryProbe?.starts ?? [])).toEqual([
    { byteLength: bogus.length, bytes: [...bogus], posted: true, error: null },
    { byteLength: bogus.length, bytes: [...bogus], posted: true, error: null },
  ]);

  await expect.poll(async () => page.evaluate(() => window.__retryProbe?.failed ?? 0)).toBe(2);
  await expect(page.getByTestId('phase')).toHaveText('failed');
  await expect(page.getByTestId('issues')).toContainText('E_PROFILE_UNKNOWN');
  await expect(page.getByTestId('issues')).not.toContainText('E_WORKER_FAILED');
  await expect(page.getByTestId('issues')).not.toContainText('detached');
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
