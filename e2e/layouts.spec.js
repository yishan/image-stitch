import { expect, test } from '@playwright/test';
import {
  chooseDirection,
  closeSettings,
  expectResultSize,
  fixture,
  gotoApp,
  openSettings,
  outputMeta,
  resultSize,
  runOnlyIn,
  uploadFiles,
  uploadScreens,
  waitForResult
} from './helpers/app.js';
import { downloadAndRead, isPng } from './helpers/downloads.js';

test.describe('布局与长图', () => {
  runOnlyIn('desktop-chromium');

  test('纵向 / 横向 / 网格输出自然尺寸正确', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 3);

    // Default direction is vertical: 3 × (500×1600).
    await expectResultSize(page, 500, 4800);

    await chooseDirection(page, '横向');
    await expectResultSize(page, 1500, 1600);

    await chooseDirection(page, '网格');
    await expectResultSize(page, 1500, 1600);
  });

  test('1+3 网格在最大间距下的预览和下载都保留四张小图', async ({ page }) => {
    await gotoApp(page);
    const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00'];
    const pngs = await page.evaluate((colors) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const ctx = canvas.getContext('2d');
      return colors.map((color) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 32, 32);
        return canvas.toDataURL('image/png').split(',')[1];
      });
    }, colors);
    await uploadFiles(page, pngs.map((png, index) => ({
      name: `color-${index}.png`,
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64')
    })));
    await expect(page.locator('.thumb')).toHaveCount(4);
    await chooseDirection(page, '网格');
    await page.getByLabel('网格布局').selectOption('1+3');
    await expectResultSize(page, 64, 54);
    const preview = page.locator('canvas.result-image');
    const readColors = async (downloadedPng) => preview.evaluate(async (canvas, png) => {
      const visibleColors = (source) => {
        const { data } = source.getContext('2d').getImageData(0, 0, source.width, source.height);
        const colors = new Set();
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] === 255) {
            colors.add(`#${[data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
          }
        }
        return [...colors].sort();
      };
      if (!png) return visibleColors(canvas);

      const response = await fetch(`data:image/png;base64,${png}`);
      const bitmap = await createImageBitmap(await response.blob());
      const decoded = document.createElement('canvas');
      decoded.width = bitmap.width;
      decoded.height = bitmap.height;
      decoded.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      return visibleColors(decoded);
    }, downloadedPng);
    const expected = [...colors].sort();
    expect(await readColors()).toEqual(expected);

    await openSettings(page);
    const spacing = page.getByLabel('图片间距', { exact: true });
    await spacing.press('End');
    await expect(spacing).toHaveValue('64');
    await closeSettings(page);
    await expect.poll(async () => (await resultSize(page)).width).toBeGreaterThan(64);
    await waitForResult(page);

    const { bytes } = await downloadAndRead(page, '下载 PNG');
    expect(isPng(bytes)).toBe(true);
    expect.soft(await readColors(), 'preview at 64 px spacing').toEqual(expected);
    expect.soft(await readColors(bytes.toString('base64')), 'downloaded PNG at 64 px spacing').toEqual(expected);
  });

  test('长图模式放宽长边上限并保持原始宽度', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 6);

    // Default (auto) mode caps the long edge at 8192 px: 426×8192.
    await waitForResult(page);
    await expect.poll(() => resultSize(page), { timeout: 20_000 }).toEqual({
      width: 426,
      height: 8192
    });
    await expect(outputMeta(page)).toContainText('8192');

    // Long-image mode keeps the 500 px width: 500×9600.
    await openSettings(page);
    await page.getByLabel('尺寸').selectOption({ label: '长图模式（保持宽度）' });
    await expectResultSize(page, 500, 9600);
  });

  test('混合尺寸图片按最大宽度居中拼接（不放大）', async ({ page }) => {
    await gotoApp(page);
    await uploadFiles(page, [
      fixture('screen-1.png'), // 500×1600
      fixture('small-600x900.png'), // 600×900
      fixture('wide-1200x400.png') // 1200×400
    ]);
    await expect(page.locator('.thumb')).toHaveCount(3);
    await expect(page.getByText(/分辨率偏小/)).toBeVisible();

    // Vertical: widest image drives the width, heights are summed.
    await expectResultSize(page, 1200, 2900);

    await chooseDirection(page, '横向');
    await expectResultSize(page, 2300, 1600);
  });
});
