import { expect, test } from '@playwright/test';
import { chooseDirection, gotoApp, runOnlyIn, uploadScreens } from './helpers/app.js';

const openFocusEditor = async (page) => {
  await gotoApp(page);
  await uploadScreens(page, 4);
  await chooseDirection(page, '网格');
  await page.getByLabel('网格布局').selectOption('2x2');
  await page.locator('.thumb-frame').first().click();
  await page.getByRole('group', { name: '填充方式' })
    .getByRole('button', { name: '填满' }).click();

  const editor = page.locator('.focus-editor');
  const percent = page.locator('.focus-editor__focus-value');
  await expect(percent).toHaveText('50% / 50%');
  await editor.scrollIntoViewIfNeeded();
  const box = await editor.boundingBox();
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  return { editor, percent, x, y, endY: Math.round(y + box.height / 4) };
};

test.describe('Focus editor · touch', () => {
  runOnlyIn('mobile-chromium');

  test('touchCancel discards the draft focus', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const { editor, percent, x, y, endY } = await openFocusEditor(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x, y, id: 1 }]
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x, y: endY, id: 1 }]
    });
    await expect(percent).not.toHaveText('50% / 50%');

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });

    await expect(editor).not.toHaveClass(/is-dragging/);
    await expect(percent).toHaveText('50% / 50%');
    await expect(page.getByLabel('焦点位置')).toHaveValue('居中');
  });
});

test.describe('Focus editor · mouse', () => {
  runOnlyIn('desktop-chromium');

  test('premature lostpointercapture discards the draft focus before pointerup', async ({ page }) => {
    const { editor, percent, x, y, endY } = await openFocusEditor(page);
    await editor.evaluate((element) => {
      element.addEventListener('pointerdown', (event) => {
        element.dataset.pointerId = String(event.pointerId);
      }, { once: true });
    });

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, endY);
    await expect(percent).not.toHaveText('50% / 50%');

    await editor.evaluate((element) => {
      const pointerId = Number(element.dataset.pointerId);
      if (!element.hasPointerCapture(pointerId)) throw new Error('Expected active pointer capture');
      element.releasePointerCapture(pointerId);
    });
    await page.mouse.move(x, endY + 1);

    await expect(editor).not.toHaveClass(/is-dragging/);
    await expect(percent).toHaveText('50% / 50%');
    await page.mouse.up();
    await expect(page.getByLabel('焦点位置')).toHaveValue('居中');
  });

  test('events from other pointers do not end the active drag', async ({ page }) => {
    const { editor, percent, x, y, endY } = await openFocusEditor(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, endY);
    await expect(percent).not.toHaveText('50% / 50%');
    const draft = await percent.textContent();

    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerdown']) {
      await editor.evaluate((element, type) => {
        element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 100, pointerType: 'touch' }));
      }, event);
      await expect(editor).toHaveClass(/is-dragging/);
      await expect(percent).toHaveText(draft);
    }

    await page.mouse.up();
    await expect(editor).not.toHaveClass(/is-dragging/);
    await expect(percent).toHaveText(draft);
    await expect(page.getByLabel('焦点位置')).toHaveValue('custom');
  });
});
