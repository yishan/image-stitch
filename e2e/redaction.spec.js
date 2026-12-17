import { expect, test } from '@playwright/test';
import {
  chooseDirection,
  expectResultSize,
  fixture,
  gotoApp,
  openSettings,
  runOnlyIn,
  uploadFiles,
  uploadScreens,
  waitForResult
} from './helpers/app.js';
import { downloadAndRead } from './helpers/downloads.js';

const regionHash = (page) => page.locator('canvas.result-image').evaluate((canvas) => {
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, Math.min(300, canvas.width), Math.min(300, canvas.height)).data;
  let hash = 0;
  for (let index = 0; index < data.length; index += 13) {
    hash = (hash * 31 + data[index]) >>> 0;
  }
  return hash;
});

test('Mask instructions stay in the toolbar, not over the result', async ({ page }) => {
  await gotoApp(page);
  await uploadScreens(page, 3);
  await waitForResult(page);
  await page.getByRole('button', { name: /^打码/ }).click();

  const overlay = page.getByRole('group', { name: '打码框选区域；在结果图上拖动创建马赛克或色块' });
  await expect(overlay).toBeVisible();
  const hint = page.locator('.redaction-toolbar__hint');
  await expect(hint).toBeVisible();
  await expect(hint).not.toBeEmpty();
  await expect(overlay).toBeEmpty();
  const imageBox = await page.locator('canvas.result-image').boundingBox();
  const hintBox = await hint.boundingBox();
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(imageBox.y);
});

for (const colorScheme of ['light', 'dark']) {
  test(`Active Colour block stays readable on hover (${colorScheme})`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'requires a fine pointer');
    await page.emulateMedia({ colorScheme });
    await gotoApp(page);
    await uploadScreens(page, 2);
    await waitForResult(page);
    await page.getByRole('button', { name: '打码', exact: true }).click();

    const button = page.getByRole('button', { name: '色块', exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.hover();

    const contrast = await button.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
      const { color, backgroundColor } = getComputedStyle(element);
      const luminance = (rgb) => {
        const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map((value) => {
          const channel = Number(value) / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const foreground = luminance(color);
      const background = luminance(backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });

    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });
}

test.describe('X4 · 本地打码', () => {
  runOnlyIn('desktop-chromium');

  const uploadSolidImage = async (page, name, color) => {
    const png = await page.evaluate(async (fill) => {
      const canvas = new OffscreenCanvas(500, 300);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    }, color);
    await uploadFiles(page, { name, mimeType: 'image/png', buffer: Buffer.from(png) });
    await expectResultSize(page, 500, 300);
  };

  const addSolidMask = async (page) => {
    await page.getByRole('button', { name: '打码', exact: true }).click();
    await page.getByRole('button', { name: '色块', exact: true }).click();
    const box = await page.locator('canvas.result-image').boundingBox();
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
    await page.mouse.up();
    await expect(page.getByRole('button', { name: '打码（1）' })).toBeVisible();
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await waitForResult(page);
  };

  const exportedCenterPixel = (page, bytes) => page.evaluate(async (source) => {
    const image = await createImageBitmap(new Blob([new Uint8Array(source)], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(image.width / 2, image.height / 2, 1, 1).data);
  }, Array.from(bytes));

  const clearAllImages = async (page) => {
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '清空', exact: true }).click();
  };

  test('undoing removal of the last image keeps its mask in the exported PNG', async ({ page }, testInfo) => {
    await gotoApp(page);
    await uploadSolidImage(page, 'original.png', '#e85545');
    await addSolidMask(page);

    const masked = await downloadAndRead(page, '下载 PNG');
    expect(await exportedCenterPixel(page, masked.bytes)).toEqual([32, 28, 23, 255]);

    await page.getByRole('button', { name: '移除第 1 张图片：original.png' }).click();
    await expect(page.locator('canvas.result-image')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expectResultSize(page, 500, 300);

    const restored = await downloadAndRead(page, '下载 PNG');
    await testInfo.attach('restored-export', { body: restored.bytes, contentType: 'image/png' });
    expect(await exportedCenterPixel(page, restored.bytes)).toEqual([32, 28, 23, 255]);
  });

  test('undoing Clear all keeps the mask in the exported PNG', async ({ page }) => {
    await gotoApp(page);
    await uploadSolidImage(page, 'original.png', '#e85545');
    await addSolidMask(page);

    await clearAllImages(page);
    await expect(page.locator('canvas.result-image')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expectResultSize(page, 500, 300);

    const { bytes } = await downloadAndRead(page, '下载 PNG');
    expect(await exportedCenterPixel(page, bytes)).toEqual([32, 28, 23, 255]);
  });

  for (const emptyAction of ['remove last image', 'clear all images', 'clear local session']) {
    test(`new uploads are unmasked after: ${emptyAction}`, async ({ page }) => {
      await gotoApp(page);
      await uploadSolidImage(page, 'original.png', '#e85545');
      await addSolidMask(page);

      if (emptyAction === 'clear all images') {
        await clearAllImages(page);
      } else if (emptyAction === 'clear local session') {
        await openSettings(page);
        await page.getByRole('button', { name: '清除本机会话' }).click();
      } else {
        await page.getByRole('button', { name: '移除第 1 张图片：original.png' }).click();
      }
      await expect(page.locator('canvas.result-image')).toHaveCount(0);
      await uploadSolidImage(page, 'replacement.png', '#3269bd');

      const { bytes } = await downloadAndRead(page, '下载 PNG');
      expect(await exportedCenterPixel(page, bytes)).toEqual([50, 105, 189, 255]);
    });
  }

  test('Mask stays fitted and drawable after settings undo', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 2);
    await expectResultSize(page, 500, 3200);

    const stage = page.locator('.stage');
    const overlay = stage.locator('.redaction-layer');
    const fit = page.getByRole('button', { name: '适应整图', exact: true });
    const width = page.getByRole('button', { name: '适应宽度', exact: true });
    const mask = page.getByRole('button', { name: /^打码/ });
    const done = page.getByRole('button', { name: '完成', exact: true });

    await width.click();
    await expect(stage).toHaveAttribute('data-preview-mode', 'width');
    await mask.click();
    await expect(stage).toHaveAttribute('data-preview-mode', 'fit');
    await page.keyboard.press('Control+z');
    await stage.evaluate((element) => { element.scrollTop = 1000; });

    await expect(mask).toHaveAttribute('aria-pressed', 'true');
    await expect(stage).toHaveAttribute('data-preview-mode', 'fit');
    await expect(fit).toHaveAttribute('aria-pressed', 'true');
    await expect(width).toBeDisabled();
    await expect(overlay).toBeInViewport();

    const image = await stage.locator('canvas.result-image').boundingBox();
    await page.mouse.move(image.x + image.width * 0.2, image.y + image.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(image.x + image.width * 0.8, image.y + image.height * 0.4, { steps: 5 });
    await page.mouse.up();
    await expect(mask).toHaveText('打码（1）');

    await waitForResult(page);
    await done.click();
    await expect(overlay).toHaveCount(0);
    await expect(stage).toHaveAttribute('data-preview-mode', 'fit');

    await page.keyboard.press('Control+Shift+z');
    await expect(stage).toHaveAttribute('data-preview-mode', 'width');
    await mask.click();
    await expect(stage).toHaveAttribute('data-preview-mode', 'fit');
    await done.click();
    await expect(width).toHaveAttribute('aria-pressed', 'true');
    await expect(stage).toHaveAttribute('data-preview-mode', 'width');
  });

  test('马赛克框选后输出像素改变，撤销与清除可恢复', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 4);
    await chooseDirection(page, '网格');
    await page.getByLabel('网格布局').selectOption('2x2');
    await waitForResult(page);

    const before = await regionHash(page);
    await page.getByRole('button', { name: /^打码/ }).click();
    const overlay = page.locator('.redaction-layer');
    await expect(overlay).toBeVisible();

    const imageBox = await page.locator('canvas.result-image').boundingBox();
    const startX = imageBox.x + imageBox.width * 0.1;
    const startY = imageBox.y + imageBox.height * 0.1;
    const endX = imageBox.x + imageBox.width * 0.4;
    const endY = imageBox.y + imageBox.height * 0.35;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();

    await waitForResult(page);
    await expect.poll(() => regionHash(page)).not.toBe(before);
    await expect(page.getByRole('button', { name: '打码（1）' })).toBeVisible();

    const after = await regionHash(page);
    await page.getByRole('button', { name: '撤销上一处' }).click();
    await waitForResult(page);
    await expect.poll(() => regionHash(page)).toBe(before);

    await page.getByRole('button', { name: '完成' }).click();
    await expect(overlay).toHaveCount(0);
    await expect.poll(() => regionHash(page)).toBe(before);
    await expect(after).not.toBe(before);
  });

  test('打码后导出的 PNG 仍是当前结果尺寸', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 4);
    await chooseDirection(page, '网格');
    await page.getByLabel('网格布局').selectOption('2x2');
    await waitForResult(page);
    await page.getByRole('button', { name: /^打码/ }).click();

    const imageBox = await page.locator('canvas.result-image').boundingBox();
    await page.mouse.move(imageBox.x + 40, imageBox.y + 40);
    await page.mouse.down();
    await page.mouse.move(imageBox.x + 160, imageBox.y + 160, { steps: 5 });
    await page.mouse.up();
    await waitForResult(page);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '下载 PNG' }).click()
    ]);
    expect(download.suggestedFilename()).toMatch(/\.png$/);
    expect(await download.failure()).toBeNull();
    await expect(page.locator('.output-meta')).toContainText('1000 × 1000 px');
  });

  test('色块打码会填满选中的区域', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 4);
    await chooseDirection(page, '网格');
    await page.getByLabel('网格布局').selectOption('2x2');
    await waitForResult(page);
    await page.getByRole('button', { name: /^打码/ }).click();
    await page.getByRole('button', { name: '色块', exact: true }).click();

    const color = page.getByLabel('色块颜色');
    await expect(color).toBeVisible();
    await color.evaluate((input) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '#ff0000');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const imageBox = await page.locator('canvas.result-image').boundingBox();
    await page.mouse.move(imageBox.x + imageBox.width * 0.1, imageBox.y + imageBox.height * 0.1);
    await page.mouse.down();
    await page.mouse.move(imageBox.x + imageBox.width * 0.4, imageBox.y + imageBox.height * 0.35, { steps: 8 });
    await page.mouse.up();
    await waitForResult(page);

    const pixel = await page.locator('canvas.result-image').evaluate((canvas) => {
      const ctx = canvas.getContext('2d');
      return Array.from(ctx.getImageData(
        Math.floor(canvas.width * 0.25),
        Math.floor(canvas.height * 0.225),
        1,
        1
      ).data).slice(0, 3);
    });
    expect(pixel).toEqual([255, 0, 0]);
  });

  test('mosaic on a transparent PNG replaces every original pixel in the selection', async ({ page }) => {
    await gotoApp(page);
    // 400×240 transparent PNG with 2 px opaque red bars every 7 px, so some
    // mosaic cells sample a bar and others sample transparency.
    const png = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(400, 240);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#db203b';
      for (let x = 0; x < canvas.width; x += 7) ctx.fillRect(x, 0, 2, canvas.height);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    await uploadFiles(page, { name: 'bars.png', mimeType: 'image/png', buffer: Buffer.from(png) });
    await expectResultSize(page, 400, 240);

    const readPixels = (source) => page.evaluate(async (bytes) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return Array.from(ctx.getImageData(0, 0, image.width, image.height).data);
    }, Array.from(source));
    const original = await readPixels((await downloadAndRead(page, '下载 PNG')).bytes);

    // Select output pixels (80,60)-(320,180): 240×120 px in 10 px mosaic cells.
    await page.getByRole('button', { name: /^打码/ }).click();
    const imageBox = await page.locator('canvas.result-image').boundingBox();
    const moveToOutputPixel = (x, y) => page.mouse.move(
      imageBox.x + x / 400 * imageBox.width,
      imageBox.y + y / 240 * imageBox.height
    );
    await moveToOutputPixel(80.5, 60.5);
    await page.mouse.down();
    await moveToOutputPixel(319.5, 179.5);
    await page.mouse.up();
    await expect(page.getByRole('button', { name: '打码（1）' })).toBeVisible();
    await waitForResult(page);
    const masked = await readPixels((await downloadAndRead(page, '下载 PNG')).bytes);

    const pixel = (data, x, y) => data.slice((y * 400 + x) * 4, (y * 400 + x) * 4 + 4).join(',');
    const inside = (x, y) => x >= 80 && x < 320 && y >= 60 && y < 180;
    const mixedCells = [];
    for (let cellY = 60; cellY < 180; cellY += 10) {
      for (let cellX = 80; cellX < 320; cellX += 10) {
        const colours = new Set();
        for (let y = cellY; y < cellY + 10; y += 1) {
          for (let x = cellX; x < cellX + 10; x += 1) colours.add(pixel(masked, x, y));
        }
        if (colours.size > 1) mixedCells.push(`${cellX},${cellY}`);
      }
    }
    let changedOutside = 0;
    for (let y = 0; y < 240; y += 1) {
      for (let x = 0; x < 400; x += 1) {
        if (!inside(x, y) && pixel(masked, x, y) !== pixel(original, x, y)) changedOutside += 1;
      }
    }

    expect(mixedCells).toEqual([]);
    expect(changedOutside).toBe(0);
  });

  test('fractional colour-block selection covers right and bottom pixels in the PNG', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 1);
    await expectResultSize(page, 500, 1600);
    await page.getByRole('button', { name: /^打码/ }).click();
    await page.getByRole('button', { name: '色块', exact: true }).click();

    const imageBox = await page.locator('canvas.result-image').boundingBox();
    const moveToOutputPixel = (x, y) => page.mouse.move(
      imageBox.x + x / 500 * imageBox.width,
      imageBox.y + y / 1600 * imageBox.height
    );
    await moveToOutputPixel(100.8, 200.8);
    await page.mouse.down();
    await moveToOutputPixel(200.8, 400.8);
    await page.mouse.up();
    await expect(page.getByRole('button', { name: '打码（1）' })).toBeVisible();
    await waitForResult(page);

    const { bytes } = await downloadAndRead(page, '下载 PNG');
    const pixels = await page.evaluate(async (png) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return Object.fromEntries([
        [100, 300], [199, 300], [200, 300], [201, 300], [150, 399], [150, 400], [150, 401]
      ].map(([x, y]) => [`${x},${y}`, Array.from(ctx.getImageData(x, y, 1, 1).data)]));
    }, Array.from(bytes));

    const ink = [32, 28, 23, 255];
    const original = [196, 78, 64, 255];
    expect(pixels).toEqual({
      '100,300': ink,
      '199,300': ink,
      '200,300': ink,
      '201,300': original,
      '150,399': ink,
      '150,400': ink,
      '150,401': [255, 255, 255, 255]
    });
  });

  test('premature lostpointercapture discards the draft mask instead of committing it', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 1);
    await expectResultSize(page, 500, 1600);

    const before = await regionHash(page);
    const mask = page.getByRole('button', { name: /^打码/ });
    await mask.click();
    await page.getByRole('button', { name: '色块', exact: true }).click();

    const overlay = page.locator('.redaction-layer');
    await expect(overlay).toBeVisible();
    await overlay.evaluate((element) => {
      window.__activeMaskPointerId = null;
      element.addEventListener('pointerdown', (event) => {
        window.__activeMaskPointerId = event.pointerId;
      }, { capture: true, once: true });
    });

    const imageBox = await page.locator('canvas.result-image').boundingBox();
    const startX = imageBox.x + imageBox.width * 0.15;
    const startY = imageBox.y + imageBox.height * 0.15;
    const endX = imageBox.x + imageBox.width * 0.75;
    const endY = imageBox.y + imageBox.height * 0.45;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 5 });
    await expect(page.locator('.redaction-drag')).toBeVisible();

    await overlay.evaluate((element) => {
      element.releasePointerCapture(window.__activeMaskPointerId);
    });
    await page.mouse.move(endX + 5, endY + 5);
    await expect(page.locator('.redaction-drag')).toHaveCount(0);
    await page.mouse.up();

    await waitForResult(page);
    await expect(mask).toHaveText('打码');
    await expect.poll(() => regionHash(page)).toBe(before);

    // Control: a normal pointerup drag still commits.
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 5 });
    await page.mouse.up();
    await expect(mask).toHaveText('打码（1）');
    await waitForResult(page);
    await expect.poll(() => regionHash(page)).not.toBe(before);
  });
});

test.describe('Mobile touch mask cancellation', () => {
  runOnlyIn('mobile-chromium');
  test.use({ isMobile: true, hasTouch: true });

  test('320px touchCancel discards the draft mask while normal touchEnd commits it', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await gotoApp(page);
    await uploadFiles(page, fixture('wide-1200x400.png'));
    await expectResultSize(page, 1200, 400);

    const before = await regionHash(page);
    const mask = page.getByRole('button', { name: /^打码/ });
    await mask.click();
    await page.getByRole('button', { name: '色块', exact: true }).click();

    const canvas = page.locator('canvas.result-image');
    await canvas.scrollIntoViewIfNeeded();
    const imageBox = await canvas.boundingBox();
    const startX = Math.round(imageBox.x + imageBox.width * 0.15);
    const startY = Math.round(imageBox.y + imageBox.height * 0.2);
    const endX = Math.round(imageBox.x + imageBox.width * 0.8);
    const endY = Math.round(imageBox.y + imageBox.height * 0.8);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: startX, y: startY, id: 1 }]
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: endX, y: endY, id: 1 }]
    });
    await expect(page.locator('.redaction-drag')).toBeVisible();

    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchCancel',
      touchPoints: []
    });

    await expect(page.locator('.redaction-drag')).toHaveCount(0);
    await waitForResult(page);
    await expect(mask).toHaveText('打码');
    await expect.poll(() => regionHash(page)).toBe(before);

    // Control: a normal touch drag ending in touchEnd (pointerup) commits the mask.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: startX, y: startY, id: 2 }]
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: endX, y: endY, id: 2 }]
    });
    await expect(page.locator('.redaction-drag')).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: []
    });

    await expect(page.locator('.redaction-drag')).toHaveCount(0);
    await expect(mask).toHaveText('打码（1）');
    await waitForResult(page);
    await expect.poll(() => regionHash(page)).not.toBe(before);
  });
});
