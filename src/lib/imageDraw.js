const extendImageEdges = (ctx, image, width, height, scale, rotate, flipX, flipY, bleed) => {
    const sides = [bleed.top, bleed.right, bleed.bottom, bleed.left];
    const turn = rotate / 90;
    const [top, right, bottom, left] = [0, 1, 2, 3].map((side) => {
        if (flipX && side % 2 === 1) side = 4 - side;
        if (flipY && side % 2 === 0) side = 2 - side;
        return sides[(side + turn) % 4];
    });
    const x = -width * scale / 2;
    const y = -height * scale / 2;
    const drawWidth = width * scale;
    const drawHeight = height * scale;

    if (top > 0) ctx.drawImage(image, 0, 0, width, 1, x, y - top, drawWidth, top);
    if (right > 0) ctx.drawImage(image, width - 1, 0, 1, height, -x, y, right, drawHeight);
    if (bottom > 0) ctx.drawImage(image, 0, height - 1, width, 1, x, -y, drawWidth, bottom);
    if (left > 0) ctx.drawImage(image, 0, 0, 1, height, x - left, y, left, drawHeight);
};

/**
 * Draw one image into an axis-aligned rect, applying rotation, flips, fit and
 * the focus offset. Shared by the export renderer and the focus editor preview.
 */
export const drawTransformedImage = (ctx, image, transform = {}, rect, options = {}) => {
    const rotate = Number(transform.rotate) || 0;
    const flipX = Boolean(transform.flipX);
    const flipY = Boolean(transform.flipY);
    const fit = options.fit || (transform.fit === 'cover' ? 'cover' : 'contain');
    const imageWidth = image.naturalWidth || image.width;
    const imageHeight = image.naturalHeight || image.height;
    const rotatedWidth = rotate % 180 === 0 ? imageWidth : imageHeight;
    const rotatedHeight = rotate % 180 === 0 ? imageHeight : imageWidth;

    const zoom = fit === 'cover' && Number.isFinite(options.zoom)
        ? Math.min(3, Math.max(1, options.zoom))
        : 1;
    const baseScale = fit === 'cover'
        ? Math.max(rect.width / rotatedWidth, rect.height / rotatedHeight)
        : Math.min(options.maxContainScale ?? 1, rect.width / rotatedWidth, rect.height / rotatedHeight);
    const scale = baseScale * zoom;
    const scaledWidth = rotatedWidth * scale;
    const scaledHeight = rotatedHeight * scale;

    const focusX = fit === 'cover'
        ? (Number.isFinite(options.focusX) ? options.focusX : transform.focusX ?? 0.5)
        : 0.5;
    const focusY = fit === 'cover'
        ? (Number.isFinite(options.focusY) ? options.focusY : transform.focusY ?? 0.5)
        : 0.5;

    // Focus slides the cropped image inside the rect: 0 = left/top edge,
    // 0.5 = centred, 1 = right/bottom edge. When the image is not cropped the
    // offsets cancel out.
    const offsetX = (rect.width - scaledWidth) * focusX;
    const offsetY = (rect.height - scaledHeight) * focusY;

    ctx.save();
    ctx.translate(
        rect.x + offsetX + scaledWidth / 2,
        rect.y + offsetY + scaledHeight / 2
    );
    ctx.rotate((rotate * Math.PI) / 180);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(
        image,
        -(imageWidth * scale) / 2,
        -(imageHeight * scale) / 2,
        imageWidth * scale,
        imageHeight * scale
    );
    if (options.edgeBleed) {
        extendImageEdges(ctx, image, imageWidth, imageHeight, scale, rotate, flipX, flipY, options.edgeBleed);
    }
    ctx.restore();
};
