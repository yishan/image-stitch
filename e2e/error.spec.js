import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  expectResultSize,
  fixture,
  gotoApp,
  outputMeta,
  runOnlyIn,
  uploadFiles,
  waitForResult,
  waitForSessionSaved
} from './helpers/app.js';

const damagedPng = (name = 'damaged.png') => ({
  name,
  mimeType: 'image/png',
  buffer: Buffer.from('not-a-valid-png-file')
});

test.describe('错误路径', () => {
  runOnlyIn('desktop-chromium');

  test('极端宽高比图片给出宽高比错误并可重试', async ({ page }) => {
    await gotoApp(page);
    await uploadFiles(page, [fixture('extreme-1200x25.png')]);

    // The file is accepted by intake (it is an image) but rejected by render.
    await expect(page.locator('.thumb')).toHaveCount(1);

    const alert = page.getByRole('alert');
    await expect(alert).toContainText('宽高比', { timeout: 20_000 });
    await expect(alert.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(outputMeta(page)).toContainText('—');
    await expect(page.locator('canvas.result-image')).toHaveCount(0);

    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(alert).toContainText(/aspect ratio/i);
    await page.getByRole('button', { name: '中文', exact: true }).click();
    await expect(alert).toContainText('宽高比');

    // Retry re-runs the render and surfaces the same deterministic error.
    await alert.getByRole('button', { name: '重试' }).click();
    await expect(page.getByRole('alert')).toContainText('宽高比', { timeout: 20_000 });
  });

  test('damaged upload next to a good image is skipped with filename notice and never breaks reload', async ({ page }) => {
    await gotoApp(page);
    const goodBuffer = await readFile(fixture('screen-1.png'));
    await uploadFiles(page, [
      { name: 'screen-1.png', mimeType: 'image/png', buffer: goodBuffer },
      damagedPng('damaged.png')
    ]);

    await expect(page.locator('.thumb')).toHaveCount(1);
    await expect(page.locator('.thumb img')).toHaveAttribute('alt', /screen-1\.png/);
    await expectResultSize(page, 500, 1600);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '下载 PNG' })).toBeEnabled();

    const notice = page.locator('.notice');
    await expect(notice).toContainText('damaged.png');
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(notice).toContainText(/unreadable/i);
    await expect(notice).toContainText('damaged.png');
    await page.getByRole('button', { name: '中文', exact: true }).click();
    await expect(notice).toContainText('无法读取');
    await expect(notice).toContainText('damaged.png');

    await waitForSessionSaved(page);
    await page.reload();
    await expect(page.locator('.thumb')).toHaveCount(1);
    await expect(page.locator('.thumb img')).toHaveAttribute('alt', /screen-1\.png/);
    await expectResultSize(page, 500, 1600);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '下载 PNG' })).toBeEnabled();
  });

  test('appending a damaged upload keeps the existing stitch and exportable result', async ({ page }) => {
    await gotoApp(page);
    await uploadFiles(page, [fixture('screen-1.png')]);
    await expectResultSize(page, 500, 1600);

    await uploadFiles(page, [damagedPng('corrupt-append.png')]);
    await expect(page.locator('.thumb')).toHaveCount(1);
    await expect(page.locator('.notice')).toContainText('corrupt-append.png');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectResultSize(page, 500, 1600);
    await expect(page.getByRole('button', { name: '下载 PNG' })).toBeEnabled();

    await waitForSessionSaved(page);
    await page.reload();
    await expect(page.locator('.thumb')).toHaveCount(1);
    await waitForResult(page);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '下载 PNG' })).toBeEnabled();
  });

  test('recovers from an already-saved unreadable image in IndexedDB', async ({ page }) => {
    const goodBytes = Array.from(await readFile(fixture('screen-1.png')));
    await page.route('**/seed-unreadable-session', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await page.goto('/seed-unreadable-session');
    await page.evaluate(async (bytes) => {
      const goodBlob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      const badBlob = new Blob(['not-a-valid-png'], { type: 'image/png' });
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('image-stitch-session', 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore('images', { keyPath: 'id' });
          request.result.createObjectStore('settings', { keyPath: 'id' });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction(['images', 'settings'], 'readwrite');
          const store = transaction.objectStore('images');
          store.put({ id: 'good', name: 'screen-1.png', type: 'image/png', lastModified: 1, blob: goodBlob });
          store.put({ id: 'bad', name: 'damaged-saved.png', type: 'image/png', lastModified: 1, blob: badBlob });
          transaction.objectStore('settings').put({
            id: 'image-revision',
            value: 'seeded-broken',
            order: [{ id: 'good' }, { id: 'bad' }]
          });
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onabort = () => reject(transaction.error);
        };
      });
    }, goodBytes);

    await gotoApp(page);
    await expect(page.locator('.thumb')).toHaveCount(1);
    await expect(page.locator('.thumb img')).toHaveAttribute('alt', /screen-1\.png/);
    await expectResultSize(page, 500, 1600);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.notice')).toContainText('damaged-saved.png');
    await expect(page.getByRole('button', { name: '下载 PNG' })).toBeEnabled();

    await waitForSessionSaved(page);
    await page.reload();
    await expect(page.locator('.thumb')).toHaveCount(1);
    await expectResultSize(page, 500, 1600);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.notice')).toHaveCount(0);
  });
});
