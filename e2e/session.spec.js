import { expect, test } from '@playwright/test';
import {
  closeSettings,
  directionGroup,
  fixture,
  gotoApp,
  openSettings,
  runOnlyIn,
  uploadFiles,
  uploadScreens,
  waitForResult,
  waitForSessionSaved
} from './helpers/app.js';

const trackImageSaveBytes = (page) => page.addInitScript(() => {
  const put = IDBObjectStore.prototype.put;
  const bytes = new WeakMap();
  window.imageSaveBytes = [];
  IDBObjectStore.prototype.put = function (row, ...args) {
    if (this.name === 'images' && row.blob instanceof Blob) {
      bytes.set(this.transaction, (bytes.get(this.transaction) ?? 0) + row.blob.size);
    } else if (this.name === 'settings' && row.id === 'image-revision') {
      this.transaction.addEventListener('complete', () => {
        window.imageSaveBytes.push(bytes.get(this.transaction) ?? 0);
      });
    }
    return put.call(this, row, ...args);
  };
});

const moveFirstThumbnailRight = async (page) => {
  await page.locator('.thumb-grip').first().focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.thumb').first()).toHaveClass(/is-dragging/);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('status').filter({ hasText: '第 1 张图片位于第 2 张图片附近。' })).toBeAttached();
  await page.keyboard.press('Space');
};

const dragFirstThumbnailOntoSecond = async (page) => {
  const grip = await page.locator('.thumb-grip').first().boundingBox();
  const target = await page.locator('.thumb').nth(1).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await expect(page.getByRole('status').filter({ hasText: '第 1 张图片位于第 2 张图片附近。' })).toBeAttached();
  await page.mouse.up();
};

const expectThumbnailOrder = async (page, names) => {
  const thumbnails = page.locator('.thumb img');
  await expect(thumbnails).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    await expect(thumbnails.nth(index)).toHaveAttribute('alt', `第 ${index + 1} 张图片：${name}`);
  }
};

test.describe('Session recovery', () => {
  runOnlyIn('desktop-chromium');

  test('reloads both images as soon as the session says it is saved', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put;
      window.sessionCommits = [];
      IDBObjectStore.prototype.put = function (row, ...args) {
        if (this.name === 'settings' && ['current', 'image-revision'].includes(row.id)) {
          this.transaction.addEventListener('complete', () => {
            window.sessionCommits.push({
              channel: row.id === 'current' ? 'settings' : 'images',
              ms: Math.round(performance.now() - window.sessionProbeStart)
            });
          });
        }
        return put.call(this, row, ...args);
      };
    });
    await gotoApp(page);
    await uploadScreens(page, 1);
    await openSettings(page);
    const status = page.getByTestId('session-status');
    const horizontal = directionGroup(page).getByRole('button', { name: '横向', exact: true });
    await expect(status).toHaveText('已保存到本机');
    await expect.poll(() => page.evaluate(() => window.sessionCommits.length)).toBe(2);

    await status.evaluate((node) => {
      window.sessionCommits = [];
      window.sessionProbeStart = performance.now();
      let sawSaving = false;
      const observer = new MutationObserver(() => {
        sawSaving ||= node.textContent === '保存中…';
        if (!sawSaving || node.textContent !== '已保存到本机') return;
        observer.disconnect();
        sessionStorage.setItem('saved-status-probe', JSON.stringify({
          commits: window.sessionCommits,
          savedAt: Math.round(performance.now() - window.sessionProbeStart)
        }));
        location.reload();
      });
      observer.observe(node, { childList: true, characterData: true, subtree: true });
    });
    // Switch layouts as soon as the newly decoded image appears, without a round trip.
    await horizontal.evaluate((button) => {
      const observer = new MutationObserver(() => {
        if (document.querySelectorAll('.thumb img').length !== 2) return;
        observer.disconnect();
        button.click();
      });
      observer.observe(document.querySelector('.rail-stack'), { childList: true, subtree: true });
    });
    const reloaded = page.waitForEvent('load');
    await uploadFiles(page, [fixture('screen-2.png')]);
    await reloaded;

    const probe = await page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-status-probe')));
    await testInfo.attach('saved-status-timing', { body: JSON.stringify(probe), contentType: 'application/json' });
    await expect(horizontal).toHaveAttribute('aria-pressed', 'true');
    await waitForResult(page);
    await openSettings(page);
    await page.screenshot({ path: testInfo.outputPath('saved-status-after-reload.png') });
    await expect.soft(page.locator('.thumb img')).toHaveCount(2, { timeout: 1000 });
    expect(probe.commits.map(({ channel }) => channel)).toEqual(expect.arrayContaining(['settings', 'images']));
    await expect(page.getByAltText(/screen-2\.png/)).toBeVisible();
  });

  test('does not report saved when an in-flight image write has been undone', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 1);
    await waitForSessionSaved(page);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      window.imageCommits = 0;
      IDBObjectStore.prototype.put = function (row, ...args) {
        const request = put.call(this, row, ...args);
        if (this.name !== 'settings' || row.id !== 'image-revision') return request;
        this.transaction.addEventListener('complete', () => window.imageCommits++);
        if (row.order.length === 2) {
          let holding = true;
          window.releaseImageWrite = () => { holding = false; };
          const keepAlive = () => { this.get(row.id).onsuccess = () => { if (holding) keepAlive(); }; };
          keepAlive();
        }
        return request;
      };
    });
    await uploadFiles(page, [fixture('screen-2.png')]);
    await expect.poll(() => page.evaluate(() => Boolean(window.releaseImageWrite))).toBe(true);
    await page.keyboard.press('Control+z');
    await expectThumbnailOrder(page, ['screen-1.png']);
    await expect(page.getByTestId('session-status')).toHaveText('保存中…');
    await page.evaluate(() => window.releaseImageWrite());
    await waitForSessionSaved(page);
    expect(await page.evaluate(() => window.imageCommits)).toBe(2);
    await page.reload();
    await expectThumbnailOrder(page, ['screen-1.png']);
  });

  for (const pendingSave of [false, true]) {
    test(`stays cleared after reload with ${pendingSave ? 'a pending' : 'no pending'} save in another tab`, async ({ page, context }, testInfo) => {
      await page.addInitScript(() => {
        const getAll = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function (...args) {
          const request = getAll.apply(this, args);
          if (this.name === 'images') request.addEventListener('success', () => {
            window.restoredImageCount = request.result.length;
          });
          return request;
        };
      });
      await gotoApp(page);
      await uploadScreens(page, 1);
      await waitForSessionSaved(page);
      await openSettings(page);

      const otherTab = await context.newPage();
      await otherTab.addInitScript(() => {
        const transaction = IDBDatabase.prototype.transaction;
        window.completedImageWrites = 0;
        IDBDatabase.prototype.transaction = function (stores, mode, ...args) {
          const tx = transaction.call(this, stores, mode, ...args);
          if (mode === 'readwrite' && tx.objectStoreNames.contains('images')) {
            tx.addEventListener('complete', () => { window.completedImageWrites += 1; });
          }
          return tx;
        };
      });
      await gotoApp(otherTab);
      await expectThumbnailOrder(otherTab, ['screen-1.png']);
      if (pendingSave) await otherTab.locator('.thumb img').click();
      const time = new Date();
      await otherTab.clock.install({ time });
      await otherTab.clock.pauseAt(new Date(time.getTime() + 1000));

      const completedWrites = () => otherTab.evaluate(() => window.completedImageWrites);
      if (pendingSave) {
        await otherTab.getByRole('button', { name: '旋转 90°', exact: true }).press('Enter');
        await expect(otherTab.locator('.thumb img')).toHaveAttribute('style', /rotate\(90deg\)/);
      }
      expect(await completedWrites()).toBe(0);
      await page.getByRole('button', { name: '清除本机会话' }).click();
      await expectThumbnailOrder(page, []);

      await otherTab.clock.runFor(600);
      if (pendingSave) await expect.poll(completedWrites).toBe(1);
      else expect(await completedWrites()).toBe(0);
      await otherTab.clock.resume();

      await page.bringToFront();
      await page.reload();
      await expect.poll(() => page.evaluate(() => window.restoredImageCount)).toBeDefined();
      const restoredImageCount = await page.evaluate(() => window.restoredImageCount);
      if (restoredImageCount > 0) {
        await expectThumbnailOrder(page, ['screen-1.png']);
        await expect(page.locator('.thumb img')).toHaveAttribute('style', /rotate\(90deg\)/);
        await waitForResult(page);
      }
      if (pendingSave) await page.screenshot({ path: testInfo.outputPath('cleared-session-reload.png') });
      await expectThumbnailOrder(page, []);
      expect(restoredImageCount).toBe(0);

      if (pendingSave) {
        await uploadFiles(page, [fixture('screen-2.png')]);
        await waitForSessionSaved(page);
        await page.reload();
        await expectThumbnailOrder(page, ['screen-2.png']);

        await openSettings(otherTab);
        await expect(otherTab.getByTestId('session-status')).toHaveText('无法保存本机会话（浏览器限制）');
      }
    });
  }

  test('persists reorder, undo and redo without putting image blobs, including after reload', async ({ page }) => {
    const originalOrder = ['screen-1.png', 'screen-2.png'];
    const reversedOrder = [...originalOrder].reverse();
    const savedBytes = () => page.evaluate(() => window.imageSaveBytes);
    await trackImageSaveBytes(page);
    await gotoApp(page);
    await uploadScreens(page, 2);
    await expect.poll(async () => (await savedBytes())[0]).toBeGreaterThan(0);

    await moveFirstThumbnailRight(page);
    await expectThumbnailOrder(page, reversedOrder);
    await expect.poll(async () => (await savedBytes()).slice(1)).toEqual([0]);
    await page.keyboard.press('Control+z');
    await expectThumbnailOrder(page, originalOrder);
    await expect.poll(async () => (await savedBytes()).slice(1)).toEqual([0, 0]);
    await page.keyboard.press('Control+Shift+z');
    await expectThumbnailOrder(page, reversedOrder);
    await expect.poll(async () => (await savedBytes()).slice(1)).toEqual([0, 0, 0]);

    await page.reload();
    await expectThumbnailOrder(page, reversedOrder);
    await moveFirstThumbnailRight(page);
    await expectThumbnailOrder(page, originalOrder);
    await expect.poll(savedBytes).toEqual([0]);
  });

  test('restores legacy session order and transforms and persists its first reorder without blob puts', async ({ page }) => {
    await trackImageSaveBytes(page);
    await page.route('**/legacy-session', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await page.goto('/legacy-session');
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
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
          store.put({ id: 'a', index: 1, name: 'a.png', type: 'image/png', lastModified: 1, blob });
          store.put({ id: 'b', index: 0, name: 'b.png', type: 'image/png', lastModified: 1, blob, transform: { rotate: 90 } });
          transaction.objectStore('settings').put({ id: 'image-revision', value: 'legacy' });
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onabort = () => reject(transaction.error);
        };
      });
    });

    await gotoApp(page);
    await expectThumbnailOrder(page, ['b.png', 'a.png']);
    const rotated = page.getByAltText(/b\.png/);
    await expect(rotated).toHaveAttribute('style', /rotate\(90deg\)/);
    await dragFirstThumbnailOntoSecond(page);
    await expectThumbnailOrder(page, ['a.png', 'b.png']);
    await expect.poll(() => page.evaluate(() => window.imageSaveBytes)).toEqual([0]);
    await page.reload();
    await expectThumbnailOrder(page, ['a.png', 'b.png']);
    await expect(rotated).toHaveAttribute('style', /rotate\(90deg\)/);
  });

  test('restores an image uploaded immediately after clearing the session', async ({ page }) => {
    await gotoApp(page);
    await uploadScreens(page, 1);
    await waitForSessionSaved(page);
    await openSettings(page);
    await page.getByRole('button', { name: '清除本机会话' }).click();
    await expect(page.locator('.thumb')).toHaveCount(0);
    const clearedAt = Date.now();
    await uploadFiles(page, [fixture('screen-2.png')]);
    await expect(page.locator('.thumb')).toHaveCount(1);
    expect(Date.now() - clearedAt).toBeLessThan(1200);
    await closeSettings(page);
    await waitForResult(page);
    // Allow both persistence debounces and the former suppression window to expire.
    await page.waitForTimeout(2000);
    await page.screenshot({ path: test.info().outputPath('before-reload.png') });
    await page.reload();
    await expect(page.locator('.thumb')).toHaveCount(1);
    await expect(page.locator('.thumb img')).toHaveAttribute('alt', /screen-2\.png/);
    await waitForResult(page);
    await page.screenshot({ path: test.info().outputPath('after-reload.png') });
  });

  test('keeps an upload and its undo step when startup restore finishes', async ({ page, context }, testInfo) => {
    await gotoApp(page);
    await uploadScreens(page, 1);
    await waitForSessionSaved(page);

    const keeper = await context.newPage();
    await keeper.route('**/session-lock', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await keeper.goto('/session-lock');
    await keeper.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('image-stitch-session');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction('images', 'readwrite');
        const store = transaction.objectStore('images');
        let holding = true;
        window.releaseSessionLock = () => {
          holding = false;
          return new Promise((done) => {
            transaction.oncomplete = () => {
              db.close();
              done();
            };
          });
        };
        const keepAlive = () => {
          store.get('keep-alive').onsuccess = () => {
            if (holding) keepAlive();
            resolve();
          };
        };
        transaction.onerror = () => reject(transaction.error);
        keepAlive();
      };
    }));

    await page.reload();
    const thumbnails = page.locator('.thumb img');
    await uploadFiles(page, [fixture('screen-2.png')]);
    await expect(page.getByAltText(/screen-1\.png/)).toHaveCount(0);
    await keeper.evaluate(() => window.releaseSessionLock());
    await keeper.close();

    await expect(thumbnails.first()).toHaveAttribute('alt', /screen-1\.png/);
    await waitForResult(page);
    await waitForSessionSaved(page);
    await page.screenshot({ path: testInfo.outputPath('after-restore.png') });
    await expect(thumbnails.nth(1)).toHaveAttribute('alt', /screen-2\.png/);

    await page.keyboard.press('Control+z');
    await expect(thumbnails).toHaveCount(1);
    await expect(thumbnails.first()).toHaveAttribute('alt', /screen-1\.png/);
    await page.keyboard.press('Control+Shift+z');
    await expect(thumbnails.nth(1)).toHaveAttribute('alt', /screen-2\.png/);
    await waitForSessionSaved(page);
    await page.reload();
    await expect(thumbnails.nth(1)).toHaveAttribute('alt', /screen-2\.png/);
  });
});
