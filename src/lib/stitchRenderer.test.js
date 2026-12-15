import test from 'node:test';
import assert from 'node:assert/strict';

const loadRendererModule = async () => {
    const renderer = await import('./stitchRenderer.js').catch(() => ({}));

    assert.equal(
        typeof renderer.getOutputScale,
        'function',
        'getOutputScale should be exported'
    );

    return renderer;
};

test('a wave seam preserves the Contain draw mapping of a narrow banner', async () => {
    const { renderStitch } = await loadRendererModule();
    const banner = { width: 500, height: 25 };
    const base = { width: 500, height: 300 };
    const renderBannerDraw = (showWave) => {
        const draws = [];
        const ctx = {
            save() {}, restore() {}, scale() {}, translate() {}, rotate() {},
            clearRect() {}, fillRect() {}, beginPath() {}, closePath() {}, rect() {},
            moveTo() {}, lineTo() {}, clip() {}, stroke() {},
            drawImage(image, ...rect) {
                if (image === banner && rect.length === 4) draws.push(rect);
            }
        };
        const plan = renderStitch({ getContext: () => ctx }, [banner, base], { showWave });
        if (showWave) assert.ok(plan.seamShadows.length > 0);
        return draws;
    };

    const straightDraw = renderBannerDraw(false);
    assert.deepEqual(straightDraw, [[-250, -12.5, 500, 25]]);
    assert.deepEqual(renderBannerDraw(true), straightDraw);
});

for (const [customEdge, edges] of [
    [1000, [0, 333, 667, 1000]],
    [512, [0, 171, 341, 512]]
]) {
    test(`1+3 clips adjacent cells at shared pixel boundaries in a ${customEdge}px export`, async () => {
        const { renderStitch } = await loadRendererModule();
        const images = Array.from({ length: 4 }, () => ({ width: 500, height: 500 }));
        images[0] = { width: 100, height: 100 };
        const clips = [];
        const heroWidths = [];
        let scale = 1;
        const ctx = {
            save() {}, restore() {}, translate() {}, rotate() {},
            scale(x) { scale *= x; },
            clearRect() {}, beginPath() {}, clip() {},
            drawImage(image, x, y, width) {
                if (image === images[0]) heroWidths.push(width * scale);
            },
            rect(x, y, width) { clips.push([x * scale, (x + width) * scale]); }
        };
        const result = renderStitch({ getContext: () => ctx }, images, {
            direction: 'collage',
            gridPreset: '1+3',
            export: { sizeMode: 'custom', customEdge }
        });

        assert.equal(result.width, customEdge);
        assert.deepEqual(clips, [[0, customEdge], ...edges.slice(1).map((right, index) => [edges[index], right])]);
        assert.deepEqual(heroWidths, [images[0].width * result.scale], 'Contain preserves the scaled native width');
    });
}

test('output scale enforces both pixel and edge limits', async () => {
    const { getOutputScale } = await loadRendererModule();

    const scale = getOutputScale(9072, 8064, {
        maxEdge: 8192,
        maxPixels: 20_000_000
    });

    assert.ok(scale < 1);
    assert.ok(9072 * scale <= 8192);
    assert.ok(9072 * 8064 * scale * scale <= 20_000_000);
});

test('output scale never enlarges a safe image', async () => {
    const { getOutputScale } = await loadRendererModule();

    assert.equal(getOutputScale(800, 600), 1);
});

test('source image dimensions stay within the allocated decode budget', async () => {
    const { getBoundedImageDimensions } = await loadRendererModule();

    assert.equal(typeof getBoundedImageDimensions, 'function', 'getBoundedImageDimensions should be exported');

    const dimensions = getBoundedImageDimensions(3024, 4032, 3_000_000);

    assert.ok(dimensions.width * dimensions.height <= 3_000_000);
    assert.ok(dimensions.width < 3024);
    assert.ok(dimensions.height < 4032);
});

test('source dimensions also respect the maximum edge', async () => {
    const { getBoundedImageDimensions } = await loadRendererModule();

    const dimensions = getBoundedImageDimensions(10_000, 100, 3_000_000, 8192);

    assert.ok(Math.max(dimensions.width, dimensions.height) <= 8192);
});

test('source aspect ratio validation rejects extreme strips', async () => {
    const { validateImageDimensions } = await loadRendererModule();

    assert.equal(typeof validateImageDimensions, 'function', 'validateImageDimensions should be exported');
    assert.throws(
        () => validateImageDimensions(10_000, 100, { maxAspectRatio: 30 }),
        (error) => error.code === 'aspectRatio' && error.params?.max === 30
    );
});
