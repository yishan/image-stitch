import test from 'node:test';
import assert from 'node:assert/strict';

const loadLayoutModule = async () => {
    const layout = await import('./stitchLayout.js').catch(() => ({}));

    assert.equal(
        typeof layout.createStitchPlan,
        'function',
        'createStitchPlan should be exported'
    );

    return layout;
};

test('direct stitch mode keeps each image at its original size and centres it', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [
        { width: 100, height: 50 },
        { width: 50, height: 50 }
    ];

    const plan = createStitchPlan(images, { direction: 'vertical', showWave: false });

    assert.equal(plan.totalWidth, 100);
    assert.equal(plan.totalHeight, 100);
    assert.equal(plan.seamShadows.length, 0);
    assert.deepEqual(
        plan.placements.map(({ x, y, width, height, topEdges, rightEdges, bottomEdges, leftEdges }) => ({
            x,
            y,
            width,
            height,
            hasWaveEdge: [topEdges, rightEdges, bottomEdges, leftEdges].some((edges) => edges?.length > 0)
        })),
        [
            { x: 0, y: 0, width: 100, height: 50, hasWaveEdge: false },
            { x: 25, y: 50, width: 50, height: 50, hasWaveEdge: false }
        ]
    );
});

test('small images are never upscaled to the widest image', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [
        { width: 1200, height: 800 },
        { width: 600, height: 400 }
    ];

    const plan = createStitchPlan(images, { direction: 'vertical', showWave: false });

    assert.equal(plan.placements[0].width, 1200);
    assert.equal(plan.placements[1].width, 600);
    assert.equal(plan.placements[1].x, 300);
    assert.equal(plan.totalWidth, 1200);
    assert.equal(plan.totalHeight, 1200);
});

test('gap and margin grow the canvas and offset placements', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [
        { width: 100, height: 50 },
        { width: 100, height: 50 }
    ];

    const plan = createStitchPlan(images, {
        direction: 'vertical',
        showWave: false,
        gap: 10,
        margin: 20
    });

    assert.equal(plan.totalWidth, 140);
    assert.equal(plan.totalHeight, 150);
    assert.deepEqual(
        plan.placements.map(({ x, y, width, height }) => ({ x, y, width, height })),
        [
            { x: 20, y: 20, width: 100, height: 50 },
            { x: 20, y: 80, width: 100, height: 50 }
        ]
    );
});

test('horizontal gap and margin are applied to width and height', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [
        { width: 60, height: 100 },
        { width: 40, height: 50 }
    ];

    const plan = createStitchPlan(images, {
        direction: 'horizontal',
        showWave: false,
        gap: 10,
        margin: 5
    });

    assert.equal(plan.totalWidth, 120);
    assert.equal(plan.totalHeight, 110);
    assert.deepEqual(
        plan.placements.map(({ x, y }) => ({ x, y })),
        [
            { x: 5, y: 5 },
            { x: 75, y: 30 }
        ]
    );
});

test('both sides of a wave share the same phase and overlap bounds', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const vertical = createStitchPlan(
        [{ width: 1201, height: 800 }, { width: 600, height: 400 }],
        { direction: 'vertical', margin: 10 }
    );
    const horizontal = createStitchPlan(
        [{ width: 400, height: 500 }, { width: 600, height: 1001 }],
        { direction: 'horizontal', margin: 10 }
    );

    const span = ({ phase, from, to }) => ({ phase, from, to });
    const verticalSpan = { phase: 10, from: 310.5, to: 910.5 };
    const horizontalSpan = { phase: 10, from: 260.5, to: 760.5 };
    assert.deepEqual(vertical.placements[0].bottomEdges.map(span), [verticalSpan]);
    assert.deepEqual(vertical.placements[1].topEdges.map(span), [verticalSpan]);
    assert.deepEqual(span(vertical.seamShadows[0]), verticalSpan);
    assert.deepEqual(horizontal.placements[0].rightEdges.map(span), [horizontalSpan]);
    assert.deepEqual(horizontal.placements[1].leftEdges.map(span), [horizontalSpan]);
    assert.deepEqual(span(horizontal.seamShadows[0]), horizontalSpan);
});

test('seam strength scales the wave amplitude', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [
        { width: 300, height: 200 },
        { width: 300, height: 200 }
    ];

    const fine = createStitchPlan(images, { direction: 'vertical', seamStrength: 'fine' });
    const regular = createStitchPlan(images, { direction: 'vertical', seamStrength: 'regular' });
    const bold = createStitchPlan(images, { direction: 'vertical', seamStrength: 'bold' });

    assert.ok(fine.placements[0].bottomEdges[0].amplitude < regular.placements[0].bottomEdges[0].amplitude);
    assert.ok(bold.placements[0].bottomEdges[0].amplitude > regular.placements[0].bottomEdges[0].amplitude);
});

test('wave stitch mode remains the default', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [
        { width: 100, height: 50 },
        { width: 100, height: 50 }
    ];

    const plan = createStitchPlan(images, { direction: 'vertical' });

    assert.equal(plan.seamShadows.length, 1);
    assert.equal(plan.placements[0].bottomEdges.length, 1);
    assert.equal(plan.placements[1].topEdges.length, 1);
});

test('wave metrics stay compact and dense across image resolutions', async () => {
    const { getRippleMetrics } = await loadLayoutModule();

    const small = getRippleMetrics(480, 320);
    const large = getRippleMetrics(3600, 2400);

    assert.ok(small.amplitude <= 5, 'small images should keep a low wave height');
    assert.ok(small.wavelength <= 28, 'small images should keep close wave spacing');
    assert.ok(large.amplitude <= 6, 'large images should not scale to bulky waves');
    assert.ok(large.wavelength <= 32, 'large images should not scale to sparse waves');
});

test('seam stroke metrics keep the divider visually thin', async () => {
    const { getSeamStrokeMetrics } = await loadLayoutModule();

    assert.equal(typeof getSeamStrokeMetrics, 'function');

    const metrics = getSeamStrokeMetrics(3600, 2400);

    assert.ok(metrics.lineWidth <= 1.5, 'seam stroke should stay thin on large images');
    assert.ok(metrics.offset <= 1.2, 'shadow offset should not make the divider look wide');
});

test('collage mode draws each shared seam shadow only once', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = Array.from({ length: 6 }, () => ({ width: 100, height: 100 }));

    const plan = createStitchPlan(images, { direction: 'collage', showWave: true });

    assert.equal(plan.seamShadows.length, 7);
    assert.equal(new Set(plan.seamShadows.map(({ orientation, x, y, from, to }) => (
        [orientation, x, y, from, to].join(':')
    ))).size, 7);
});

test('collage wave segments match across adjacent images but stop at exposed edges and gaps', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = [[300, 100], [60, 60], [100, 100], [80, 90], [80, 40], [80, 90]]
        .map(([width, height]) => ({ width, height }));
    const { placements, seamShadows } = createStitchPlan(images, { direction: 'collage', gap: 10, margin: 5 });
    const [upperLeft, upperMiddle, upperRight, lowerLeft, lowerMiddle, lowerRight] = placements;
    const verticalSpan = ({ x, phase, from, to }) => [x, phase, from, to];
    const horizontalSpan = ({ y, phase, from, to }) => [y, phase, from, to];

    assert.deepEqual(upperLeft.rightEdges.map(verticalSpan), [[305, 5, 25, 85]]);
    assert.deepEqual(upperMiddle.leftEdges.map(verticalSpan), [[315, 5, 25, 85]]);
    assert.deepEqual(upperLeft.bottomEdges.map(horizontalSpan), [[105, 5, 115, 195], [105, 5, 295, 305]]);
    assert.deepEqual(lowerLeft.topEdges.map(horizontalSpan), [[115, 5, 115, 195]]);
    assert.deepEqual(lowerRight.topEdges.map(horizontalSpan), [[115, 5, 295, 305]]);
    assert.deepEqual(upperMiddle.bottomEdges, []);
    assert.deepEqual(upperRight.bottomEdges, []);
    assert.deepEqual(lowerMiddle.topEdges, []);
    assert.deepEqual(seamShadows.filter((edge) => edge.orientation === 'horizontal').map(horizontalSpan),
        upperLeft.bottomEdges.map(horizontalSpan));
});

test('rotation swaps the placement dimensions', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const plan = createStitchPlan([
        { width: 500, height: 1600, transform: { rotate: 90 } }
    ], { direction: 'vertical', showWave: false });

    assert.equal(plan.totalWidth, 1600);
    assert.equal(plan.totalHeight, 500);
    assert.deepEqual(
        { width: plan.placements[0].width, height: plan.placements[0].height, rotate: plan.placements[0].transform.rotate },
        { width: 1600, height: 500, rotate: 90 }
    );
});

test('cover fits each image to the cross axis and may upscale', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const plan = createStitchPlan([
        { width: 500, height: 1000 },
        { width: 300, height: 600, transform: { fit: 'cover' } }
    ], { direction: 'vertical', showWave: false });

    assert.equal(plan.totalWidth, 500);
    assert.equal(plan.placements[0].width, 500);
    assert.equal(plan.placements[1].width, 500);
    assert.equal(plan.placements[1].height, 1000);
    assert.equal(plan.totalHeight, 2000);
});

test('cover in horizontal layouts fills the common height', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const plan = createStitchPlan([
        { width: 600, height: 300, transform: { fit: 'cover' } },
        { width: 900, height: 200 }
    ], { direction: 'horizontal', showWave: false });

    assert.equal(plan.totalHeight, 300);
    assert.equal(plan.placements[0].height, 300);
    assert.equal(plan.placements[1].height, 200);
    assert.equal(plan.placements[0].width, 600);
});

test('2×2 grid produces deterministic cells including an odd last row', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = Array.from({ length: 3 }, () => ({ width: 500, height: 1600 }));
    const plan = createStitchPlan(images, {
        direction: 'collage',
        gridPreset: '2x2',
        gap: 16,
        margin: 24,
        showWave: true
    });

    assert.equal(plan.direct, true);
    assert.equal(plan.seamShadows.length, 0);
    assert.equal(plan.totalWidth, 1016 + 48);
    assert.equal(plan.totalHeight, 2 * 500 + 16 + 48);
    assert.deepEqual(plan.placements.map(({ x, y, width, height }) => ({ x, y, width, height })), [
        { x: 24, y: 24, width: 500, height: 500 },
        { x: 540, y: 24, width: 500, height: 500 },
        { x: 24, y: 540, width: 1016, height: 500 }
    ]);
});

test('1+2 hero grid lays a hero row above two cells', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const images = Array.from({ length: 3 }, () => ({ width: 500, height: 1600 }));
    const plan = createStitchPlan(images, {
        direction: 'collage',
        gridPreset: '1+2',
        gap: 16,
        margin: 0,
        showWave: true
    });

    assert.equal(plan.direct, true);
    assert.deepEqual(plan.placements.map(({ width, height }) => ({ width, height })), [
        { width: 1016, height: 610 },
        { width: 500, height: 375 },
        { width: 500, height: 375 }
    ]);
    assert.equal(plan.totalHeight, 610 + 16 + 375);
});

for (const { size, cellWidth, cellHeight, heroWidth, heroHeight } of [
    { size: 32, cellWidth: 16, cellHeight: 12, heroWidth: 176, heroHeight: 106 },
    { size: 16, cellWidth: 8, cellHeight: 6, heroWidth: 152, heroHeight: 91 },
    { size: 1, cellWidth: 1, cellHeight: 1, heroWidth: 131, heroHeight: 79 }
]) {
    test(`1+3 fits four ${size}×${size} images at 64 px spacing`, async () => {
        const { createStitchPlan } = await loadLayoutModule();
        const images = Array.from({ length: 4 }, () => ({ width: size, height: size }));
        const plan = createStitchPlan(images, { direction: 'collage', gridPreset: '1+3', gap: 64, margin: 4 });

        const sideY = 4 + heroHeight + 64;
        const cellStep = cellWidth + 64;
        assert.deepEqual(plan.placements.slice(1).map(({ width }) => width), [cellWidth, cellWidth, cellWidth]);
        assert.equal(plan.totalWidth, heroWidth + 8);
        assert.equal(plan.totalHeight, sideY + cellHeight + 4);
        assert.deepEqual(plan.placements.map(({ x, y, width, height }) => ({ x, y, width, height })), [
            { x: 4, y: 4, width: heroWidth, height: heroHeight },
            { x: 4, y: sideY, width: cellWidth, height: cellHeight },
            { x: 4 + cellStep, y: sideY, width: cellWidth, height: cellHeight },
            { x: 4 + 2 * cellStep, y: sideY, width: cellWidth, height: cellHeight }
        ]);
    });
}

test('1+3 keeps its geometry when the existing width fits the gaps', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const settings = { direction: 'collage', gridPreset: '1+3', gap: 64 };
    const images = Array.from({ length: 4 }, () => ({ width: 128, height: 128 }));
    const plan = createStitchPlan(images, settings);

    assert.equal(plan.totalWidth, 320);
    assert.equal(plan.totalHeight, 304);
    assert.deepEqual(plan.placements.map(({ x, y, width, height }) => ({ x, y, width, height })), [
        { x: 0, y: 0, width: 320, height: 192 },
        { x: 0, y: 256, width: 64, height: 48 },
        { x: 128, y: 256, width: 64, height: 48 },
        { x: 256, y: 256, width: 64, height: 48 }
    ]);

    const tinyImages = Array.from({ length: 3 }, () => ({ width: 1, height: 1 }));
    const partialPlan = createStitchPlan(tinyImages, settings);
    assert.equal(partialPlan.totalWidth, 66);
    assert.deepEqual(partialPlan.placements.map(({ width }) => width), [66, 1, 1]);
});

test('grid presets keep fit and focus on each placement', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const plan = createStitchPlan([{
        width: 500,
        height: 1600,
        transform: { fit: 'cover', focusX: 0, focusY: 1 }
    }], { direction: 'collage', gridPreset: '2x2' });

    assert.equal(plan.placements[0].fit, 'cover');
    assert.equal(plan.placements[0].transform.focusX, 0);
    assert.equal(plan.placements[0].transform.focusY, 1);
});

test('grid presets never overlap or leave gaps in the row flow', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    for (const count of [1, 2, 3, 4, 5, 6]) {
        const images = Array.from({ length: count }, () => ({ width: 500, height: 1600 }));
        for (const gridPreset of ['2x2', '1+2', '1+3']) {
            const plan = createStitchPlan(images, { direction: 'collage', gridPreset, gap: 16, margin: 10 });
            const area = plan.placements.reduce((sum, placement) => sum + placement.width * placement.height, 0);
            assert.ok(area > 0);
            plan.placements.forEach((placement) => {
                assert.ok(placement.x >= 10 && placement.y >= 10);
                assert.ok(placement.x + placement.width <= plan.totalWidth - 10 + 0.001);
                assert.ok(placement.y + placement.height <= plan.totalHeight - 10 + 0.001);
            });
        }
    }
});

test('grid cell aspect matches the fixed-cell plans', async () => {
    const { getGridCellAspect } = await loadLayoutModule();

    assert.equal(getGridCellAspect('2x2', 0, 4), 1);
    assert.equal(getGridCellAspect('2x2', 1, 4), 1);
    assert.equal(getGridCellAspect('2x2', 2, 3), 2);
    assert.equal(getGridCellAspect('1+2', 0, 3).toFixed(3), (1 / 0.6).toFixed(3));
    assert.equal(getGridCellAspect('1+2', 1, 3).toFixed(3), (1 / 0.75).toFixed(3));
    assert.equal(getGridCellAspect('1+3', 1, 4).toFixed(3), ((2 / 3) / 0.5).toFixed(3));
    assert.equal(getGridCellAspect('auto', 0, 4), 1);
});

test('grid cell aspect equals every placement aspect when gap and margin are zero', async () => {
    const { createStitchPlan, getGridCellAspect } = await loadLayoutModule();
    for (const count of [1, 2, 3, 4, 5, 6]) {
        const images = Array.from({ length: count }, () => ({ width: 1000, height: 1600 }));
        for (const gridPreset of ['2x2', '1+2', '1+3']) {
            const plan = createStitchPlan(images, { direction: 'collage', gridPreset, gap: 0, margin: 0 });
            plan.placements.forEach((placement, index) => {
                assert.equal(
                    getGridCellAspect(gridPreset, index, count).toFixed(3),
                    (placement.width / placement.height).toFixed(3),
                    `${gridPreset} image ${index + 1} of ${count}`
                );
            });
        }
    }
});

test('only fixed grid placements carry a zoom value', async () => {
    const { createStitchPlan } = await loadLayoutModule();
    const zoomed = { width: 500, height: 1600, transform: { zoom: 2, fit: 'cover' } };

    const grid = createStitchPlan([zoomed], { direction: 'collage', gridPreset: '2x2' });
    assert.equal(grid.placements[0].zoom, 2);

    const vertical = createStitchPlan([zoomed], { direction: 'vertical' });
    assert.equal(vertical.placements[0].zoom, 1);
});

test('getResolutionSummary distinguishes centred contain vs upscaled cover across layouts', async () => {
    const { getResolutionSummary } = await loadLayoutModule();
    const wide = { width: 1200, height: 400 };
    const medium = { width: 600, height: 900 };
    const tall = { width: 500, height: 1600 };

    // Vertical: contain keeps narrow images centred; cover enlarges them to max width.
    assert.deepEqual(
        getResolutionSummary([wide, tall], { direction: 'vertical' }),
        { centered: 1, upscaled: 0 }
    );
    assert.deepEqual(
        getResolutionSummary([wide, { ...tall, transform: { fit: 'cover' } }], { direction: 'vertical' }),
        { centered: 0, upscaled: 1 }
    );
    assert.deepEqual(
        getResolutionSummary([wide, medium, { ...tall, transform: { fit: 'cover' } }], { direction: 'vertical' }),
        { centered: 1, upscaled: 1 }
    );

    // Horizontal: compares rotated heights; cover enlarges short images to max height.
    assert.deepEqual(
        getResolutionSummary([wide, tall], { direction: 'horizontal' }),
        { centered: 1, upscaled: 0 }
    );
    assert.deepEqual(
        getResolutionSummary([{ ...wide, transform: { fit: 'cover' } }, tall], { direction: 'horizontal' }),
        { centered: 0, upscaled: 1 }
    );

    // Rotation swaps axes before comparison.
    assert.deepEqual(
        getResolutionSummary(
            [{ ...tall, transform: { rotate: 90 } }, { ...tall, transform: { fit: 'cover' } }],
            { direction: 'vertical' }
        ),
        { centered: 0, upscaled: 1 }
    );

    // Auto grid ignores cover and keeps every image at original size within its row.
    assert.deepEqual(
        getResolutionSummary(
            [{ ...wide, transform: { fit: 'cover' } }, tall],
            { direction: 'collage', gridPreset: 'auto' }
        ),
        { centered: 1, upscaled: 0 }
    );

    // Fixed 2x2 grid: cells are 1200x1200; cover upscales both 1200x400 and 500x1600,
    // while contain centres 600x900 (strictly smaller on both axes) without upscaling.
    assert.deepEqual(
        getResolutionSummary(
            [{ ...wide, transform: { fit: 'cover' } }, { ...tall, transform: { fit: 'cover' } }],
            { direction: 'collage', gridPreset: '2x2' }
        ),
        { centered: 0, upscaled: 2 }
    );
    assert.deepEqual(
        getResolutionSummary([wide, medium], { direction: 'collage', gridPreset: '2x2' }),
        { centered: 1, upscaled: 0 }
    );

    // Fixed-grid Cover zoom enlarges even when baseScale is 1.
    const square = { width: 1000, height: 1000 };
    assert.deepEqual(
        getResolutionSummary(
            [{ ...square, transform: { fit: 'cover', zoom: 1 } }, square],
            { direction: 'collage', gridPreset: '2x2' }
        ),
        { centered: 0, upscaled: 0 }
    );
    assert.deepEqual(
        getResolutionSummary(
            [{ ...square, transform: { fit: 'cover', zoom: 2 } }, square],
            { direction: 'collage', gridPreset: '2x2' }
        ),
        { centered: 0, upscaled: 1 }
    );
});
