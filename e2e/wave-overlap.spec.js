import { expect, test } from '@playwright/test';
import {
  chooseDirection, expectResultSize, fixture, gotoApp, openSettings, runOnlyIn, uploadFiles
} from './helpers/app.js';
import { downloadAndRead, pngSize } from './helpers/downloads.js';

const makeWaveTestImage = (page, name, height, color, markEdges = false, markerWidth = 14) => (
  page.evaluate(({ height, color, markEdges, markerWidth }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 500;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 500, height);
    if (markEdges) {
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 4, markerWidth, 17);
      ctx.fillStyle = '#00ff00';
      ctx.fillRect(canvas.width - markerWidth, 4, markerWidth, 17);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, { height, color, markEdges, markerWidth }).then((base64) => ({
    name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64')
  }))
);

const compareSeamPixels = (page, wave, straight, { horizontal, seam, from, to, end }) => (
  page.evaluate(async ({ pngs, horizontal, seam, from, to, end }) => {
    const readPixels = async (dataUrl) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    };
    const [wavy, flat] = await Promise.all(pngs.map(readPixels));
    const length = end ?? (horizontal ? wavy.height : wavy.width);
    let outside = 0;
    let outsideAlpha = 0;
    let insideAlpha = 0;
    let shiftedImageColor = 0;
    for (let along = 0; along < length; along += 1) {
      for (let across = seam - 8; across < seam + 8; across += 1) {
        const x = horizontal ? across : along;
        const y = horizontal ? along : across;
        const index = (y * wavy.width + x) * 4;
        if (wavy.data.subarray(index, index + 4).every((value, i) => value === flat.data[index + i])) continue;
        if (along < from || along >= to) {
          outside += 1;
          if (wavy.data[index + 3] !== flat.data[index + 3]) outsideAlpha += 1;
        } else {
          if (wavy.data[index + 3] !== flat.data[index + 3]) insideAlpha += 1;
          if (flat.data[index + 3] !== 255) continue;
          // Gray strokes can't increase red-to-blue contrast on an opaque pixel.
          const redContrast = wavy.data[index] - wavy.data[index + 2];
          const flatContrast = flat.data[index] - flat.data[index + 2];
          if (redContrast > flatContrast + 32) shiftedImageColor += 1;
        }
      }
    }
    return { outside, outsideAlpha, insideAlpha, shiftedImageColor };
  }, {
    pngs: [wave, straight].map((bytes) => `data:image/png;base64,${bytes.toString('base64')}`),
    horizontal, seam, from, to, end
  })
);

const countEdgeMarkers = (page, bytes) => (
  page.evaluate(async (dataUrl) => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let red = 0;
    let green = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 2] !== 0 || data[i + 3] !== 255) continue;
      if (data[i] === 255 && data[i + 1] === 0) red += 1;
      if (data[i] === 0 && data[i + 1] === 255) green += 1;
    }
    return { red, green };
  }, `data:image/png;base64,${bytes.toString('base64')}`)
);

test.describe('Wave seam overlap', () => {
  runOnlyIn('desktop-chromium');

  test('default Contain wave export preserves both edges of a 500×25 banner', async ({ page }, testInfo) => {
    await gotoApp(page);
    await uploadFiles(page, await Promise.all([
      makeWaveTestImage(page, 'banner.png', 25, '#ffff00', true),
      makeWaveTestImage(page, 'base.png', 300, '#0000ff')
    ]));
    await expect(page.getByRole('checkbox', { name: '波浪接缝' })).toBeChecked();
    await expectResultSize(page, 500, 325);

    const { download, bytes } = await downloadAndRead(page, '下载 PNG');
    const exportPath = testInfo.outputPath('contain-wave-export.png');
    await download.saveAs(exportPath);
    await testInfo.attach('contain-wave-export', { path: exportPath, contentType: 'image/png' });
    expect(pngSize(bytes)).toEqual({ width: 500, height: 325 });

    const result = await page.evaluate(async (dataUrl) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let red = 0;
      let green = 0;
      let transparent = 0;
      let nonOpaqueAwayFromSeam = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0) red += 1;
        if (data[i] === 0 && data[i + 1] === 255 && data[i + 2] === 0) green += 1;
        const y = Math.floor(i / (4 * canvas.width));
        if (data[i + 3] === 0) transparent += 1;
        if (Math.abs(y - 25) > 4 && data[i + 3] !== 255) nonOpaqueAwayFromSeam += 1;
      }
      const pixel = (x, y) => Array.from(data.subarray((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3));
      return { red, green, transparent, nonOpaqueAwayFromSeam, peak: pixel(4, 26), trough: pixel(12, 23) };
    }, `data:image/png;base64,${bytes.toString('base64')}`);

    expect.soft([result.red, result.green], 'both edge markers survive intact').toEqual([238, 238]);
    expect(result.peak[0], 'yellow banner reaches into the blue image').toBeGreaterThan(result.peak[2]);
    expect(result.trough[2], 'blue image reaches into the yellow banner').toBeGreaterThan(result.trough[0]);
    expect(result.transparent, 'the wave leaves no transparent gaps').toBe(0);
    expect(result.nonOpaqueAwayFromSeam, 'the result is opaque outside the antialiased wave').toBe(0);
  });

  for (const { direction, width, height, from, to, seams } of [
    { direction: '横向', width: 1700, height: 1600, from: 600, to: 1000, seams: [500, 1200] },
    { direction: '纵向', width: 1200, height: 2000, from: 350, to: 850, seams: [1600, 400] }
  ]) {
    for (const [index, seam] of seams.entries()) {
      const order = index === 0 ? 'tall first' : 'wide first';
      test(`${direction}, ${order}: waves change only the shared edge`, async ({ page }, testInfo) => {
        const images = [fixture('screen-1.png'), fixture('wide-1200x400.png')];
        if (index === 1) images.reverse();
        await gotoApp(page);
        await uploadFiles(page, images);
        await chooseDirection(page, direction);
        await expectResultSize(page, width, height);
        const { bytes: wave } = await downloadAndRead(page, '下载 PNG');

        await page.getByRole('checkbox', { name: '波浪接缝' }).uncheck();
        await expectResultSize(page, width, height);
        const { bytes: straight } = await downloadAndRead(page, '下载 PNG');

        await testInfo.attach('wave-export', { body: wave, contentType: 'image/png' });
        const changed = await compareSeamPixels(page, wave, straight, {
          horizontal: direction === '横向', seam, from, to
        });
        expect(changed.shiftedImageColor, 'the wave clips and moves image color in the overlap').toBeGreaterThan(0);
        expect(changed.outside, 'pixels changed outside the overlap').toBe(0);
      });
    }
  }

  test('Grid Auto: default wave export preserves both ends of a narrow banner', async ({ page }, testInfo) => {
    await gotoApp(page);
    await uploadFiles(page, await Promise.all([
      makeWaveTestImage(page, 'banner.png', 25, '#ffff00', true, 20),
      makeWaveTestImage(page, 'base.png', 300, '#0000ff')
    ]));
    await chooseDirection(page, '网格');
    await expect(page.getByLabel('网格布局')).toHaveValue('auto');
    const waveToggle = page.getByRole('checkbox', { name: '波浪接缝' });
    await expect(waveToggle).toBeChecked();
    await expectResultSize(page, 1000, 300);

    const { bytes: wave } = await downloadAndRead(page, '下载 PNG');
    await waveToggle.uncheck();
    await expectResultSize(page, 1000, 300);
    const { bytes: straight } = await downloadAndRead(page, '下载 PNG');
    await testInfo.attach('auto-grid-wave-on', { body: wave, contentType: 'image/png' });
    await testInfo.attach('auto-grid-wave-off', { body: straight, contentType: 'image/png' });
    expect(pngSize(wave)).toEqual({ width: 1000, height: 300 });

    const [wavyMarkers, flatMarkers] = await Promise.all([
      countEdgeMarkers(page, wave), countEdgeMarkers(page, straight)
    ]);
    expect(flatMarkers.red).toBeGreaterThan(300);
    expect(flatMarkers.green).toBeGreaterThan(300);
    expect.soft(wavyMarkers.red, 'wave preserves the left red marker').toBeGreaterThan(flatMarkers.red * 0.9);
    expect.soft(wavyMarkers.green, 'wave preserves the right green marker').toBeGreaterThan(flatMarkers.green * 0.9);

    const changed = await compareSeamPixels(page, wave, straight, {
      // Include the partially covered rows at the banner's half-pixel ends.
      horizontal: true, seam: 500, from: 137, to: 163
    });
    expect(changed.shiftedImageColor, 'the shared wave moves banner color into the blue image').toBeGreaterThan(0);
    expect(changed.outsideAlpha, 'the wave leaves exposed edges straight').toBe(0);
  });

  for (const gap of [0, 32]) {
    test(`Grid Auto: waves stay on shared edges at ${gap} px spacing`, async ({ page }, testInfo) => {
      await gotoApp(page);
      await uploadFiles(page, [
        fixture('screen-1.png'), fixture('wide-1200x400.png'),
        fixture('screen-2.png'), fixture('small-600x900.png')
      ]);
      await chooseDirection(page, '网格');
      await expect(page.getByLabel('网格布局')).toHaveValue('auto');
      if (gap) {
        await openSettings(page);
        await page.getByLabel('图片间距').fill(String(gap));
      }
      await expectResultSize(page, 1700 + gap, 3200 + gap);
      const { download, bytes: wave } = await downloadAndRead(page, '下载 PNG');
      const exportPath = testInfo.outputPath('wave-export.png');
      await download.saveAs(exportPath);
      await testInfo.attach('wave-export', { path: exportPath, contentType: 'image/png' });

      await page.getByRole('checkbox', { name: '波浪接缝' }).uncheck();
      await expectResultSize(page, 1700 + gap, 3200 + gap);
      const { bytes: straight } = await downloadAndRead(page, '下载 PNG');

      const sideBySide = await compareSeamPixels(page, wave, straight, {
        horizontal: true, seam: 500, from: 600, to: 1000, end: 1592
      });
      const betweenRows = await compareSeamPixels(page, wave, straight, {
        horizontal: false, seam: 1600, from: 300, to: 500
      });
      expect.soft(sideBySide.outsideAlpha, 'keep exposed sides straight').toBe(0);
      expect.soft(betweenRows.outsideAlpha, 'keep empty space between rows clear').toBe(0);
      expect(sideBySide.insideAlpha, 'keep the wave between side-by-side images').toBeGreaterThan(0);
      expect(betweenRows.insideAlpha, 'keep the wave between rows').toBeGreaterThan(0);
    });
  }
});
