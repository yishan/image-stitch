import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  gotoApp,
  openSettings,
  runOnlyIn,
  selectFormat,
  setRangeWithKeyboard,
  uploadScreens,
  waitForResult
} from './helpers/app.js';
import { downloadAndRead, isJpeg, jpegSize } from './helpers/downloads.js';

test.describe('Render invalidation', () => {
  runOnlyIn('desktop-chromium');

  test('display and export-action settings do not encode the output again', async ({ page }) => {
    await gotoApp(page);
    if (process.env.STITCH_BENCH) {
      const bytes = await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 4000;
        const context = canvas.getContext('2d');
        for (let y = 0; y < 4000; y += 20) {
          context.fillStyle = `hsl(${y % 360} 70% 50%)`;
          context.fillRect(0, y, 4000, 20);
        }
        const blob = await new Promise((resolve) => canvas.toBlob(resolve));
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      });
      await page.locator('input[type="file"]').setInputFiles([1, 2].map((index) => ({
        name: `large-${index}.png`, mimeType: 'image/png', buffer: Buffer.from(bytes)
      })));
    } else {
      await uploadScreens(page, 2);
    }
    await waitForResult(page);
    await expect(page.locator('.output-meta__size')).toHaveText(/^\d/);
    await page.evaluate(() => {
      window.encodeCount = 0;
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        window.encodeCount += 1;
        return original.apply(this, args);
      };
    });

    const measure = async (action, change) => {
      await page.evaluate(() => { window.actionStarted = performance.now(); });
      await change();
      // Allow the 160 ms render debounce to fire, including on the broken path.
      await page.waitForTimeout(250);
      await expect(page.locator('.stage')).toHaveAttribute('aria-busy', 'false');
      if (action === 'pixel-gap') {
        await expect(page.locator('.output-meta__size')).toHaveText(/^\d/);
      }
      const result = await page.evaluate(() => ({
        count: window.encodeCount,
        ms: Math.round(performance.now() - window.actionStarted)
      }));
      console.log(`${action}: encodes=${result.count}, ms=${result.ms}`);
      return result.count;
    };

    expect.soft(await measure('fit-width', () => page.locator('.preview-modes button').nth(1).click())).toBe(0);
    await openSettings(page);
    expect.soft(await measure('slice-only', () => page.getByLabel('切片高度', { exact: true }).selectOption('2048'))).toBe(0);
    expect.soft(await measure('locale-only', () => page.getByRole('button', { name: 'English', exact: true }).click())).toBe(0);
    await openSettings(page);
    const before = await page.evaluate(() => window.encodeCount);
    expect(await measure('pixel-gap', () => setRangeWithKeyboard(page, 'Spacing', 1))).toBeGreaterThan(before);
  });
});

test.describe('Quality edits', () => {
  runOnlyIn('desktop-chromium');

  const sizeText = (bytes) => `${Math.max(1, Math.round(bytes.length / 1024))} KB`;

  const previewHash = (page) => page.locator('canvas.result-image').evaluate(async (canvas) => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  });

  const downloadSlices = async (page) => {
    const downloads = [];
    page.on('download', (download) => downloads.push(download));
    await page.getByRole('button', { name: '下载 2 张切片' }).click();
    await expect.poll(() => downloads.length, { timeout: 20_000 }).toBe(2);
    page.removeAllListeners('download');
    const files = await Promise.all(downloads.map(async (download) => fs.readFile(await download.path())));
    return files.reduce((total, bytes) => total + bytes.length, 0);
  };

  test('re-encode Download, slices and the byte count without redrawing the preview', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 2);
    await selectFormat(page, 'JPEG');
    await waitForResult(page);
    const size = page.locator('.output-meta__size');
    const at90 = await downloadAndRead(page, '下载 JPEG');
    await expect(size).toHaveText(sizeText(at90.bytes));
    const hash = await previewHash(page);

    await page.evaluate(() => {
      window.drawCount = 0;
      const original = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (...args) {
        window.drawCount += 1;
        return original.apply(this, args);
      };
      window.busyStates = [];
      new MutationObserver(() => {
        window.busyStates.push(document.querySelector('.stage').getAttribute('aria-busy'));
      }).observe(document.querySelector('.stage'), { attributeFilter: ['aria-busy'] });
    });

    await openSettings(page);
    await setRangeWithKeyboard(page, '质量', 2, 'ArrowLeft');
    await expect(page.getByLabel('质量')).toHaveValue('80');
    await expect(size).not.toHaveText(sizeText(at90.bytes));
    const at80 = await downloadAndRead(page, '下载 JPEG');
    expect(isJpeg(at80.bytes)).toBe(true);
    expect(jpegSize(at80.bytes)).toEqual({ width: 500, height: 3200 });
    expect(at80.bytes.length).toBeLessThan(at90.bytes.length);
    await expect(size).toHaveText(sizeText(at80.bytes));
    expect(await page.evaluate(() => window.drawCount)).toBe(0);

    await openSettings(page);
    await page.getByLabel('切片高度', { exact: true }).selectOption('2048');
    const slicesAt80 = await downloadSlices(page);
    await openSettings(page);
    await setRangeWithKeyboard(page, '质量', 2);
    await expect(page.getByLabel('质量')).toHaveValue('90');
    expect(await downloadSlices(page)).toBeGreaterThan(slicesAt80);

    expect(await page.evaluate(() => window.busyStates)).toEqual([]);
    expect(await previewHash(page)).toBe(hash);
  });

  test('a superseded quality encode that finishes last cannot replace the byte count', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 2);
    await selectFormat(page, 'JPEG');
    await waitForResult(page);
    const size = page.locator('.output-meta__size');
    await expect(size).toHaveText(/^\d/);
    await page.evaluate(() => {
      window.originalToBlob = HTMLCanvasElement.prototype.toBlob;
      window.heldEncodes = {};
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        return window.originalToBlob.call(this, (blob) => {
          window.heldEncodes[quality] = () => callback(blob);
        }, type, quality);
      };
    });

    await openSettings(page);
    await setRangeWithKeyboard(page, '质量', 1, 'ArrowLeft');
    await page.waitForFunction(() => window.heldEncodes[0.85]);
    await setRangeWithKeyboard(page, '质量', 1, 'ArrowLeft');
    await page.waitForFunction(() => window.heldEncodes[0.8]);
    await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.originalToBlob; });

    await page.evaluate(() => window.heldEncodes[0.8]());
    await expect(size).toHaveText(/^\d/);
    const current = await size.textContent();
    await page.evaluate(() => window.heldEncodes[0.85]());
    await page.waitForTimeout(250);
    await expect(size).toHaveText(current);

    const { bytes } = await downloadAndRead(page, '下载 JPEG');
    await expect(size).toHaveText(sizeText(bytes));
  });
});
