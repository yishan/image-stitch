export const MAX_IMAGE_COUNT = 6;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const isImageFile = (file) => file?.type?.startsWith('image/');

const createDefaultId = () => (
    globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)
);

export const addImageFiles = (existingImages, files, options = {}) => {
    const {
        maxImages = MAX_IMAGE_COUNT,
        maxFileBytes = MAX_FILE_BYTES,
        createUrl = (file) => URL.createObjectURL(file),
        createId = createDefaultId
    } = options;
    const sourceFiles = Array.from(files || []);
    const imageFiles = sourceFiles.filter(isImageFile);
    const sizeValidFiles = imageFiles.filter((file) => (
        typeof file.size !== 'number' || file.size <= maxFileBytes
    ));
    const availableSlots = Math.max(0, maxImages - existingImages.length);
    const acceptedFiles = sizeValidFiles.slice(0, availableSlots);
    const addedImages = acceptedFiles.map((file) => ({
        id: createId(file),
        file,
        url: createUrl(file)
    }));

    return {
        images: [...existingImages, ...addedImages],
        addedImages,
        rejected: {
            nonImage: sourceFiles.length - imageFiles.length,
            tooLarge: imageFiles.length - sizeValidFiles.length,
            overLimit: Math.max(0, sizeValidFiles.length - acceptedFiles.length)
        }
    };
};

export const probeImageUrl = (url) => new Promise((resolve) => {
    if (typeof Image !== 'function') {
        resolve(true);
        return;
    }

    const image = new Image();
    const finish = (readable) => {
        image.onload = null;
        image.onerror = null;
        image.src = '';
        resolve(readable);
    };

    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0);
    image.onerror = () => finish(false);
    image.src = url;
});

export const addReadableImageFiles = async (existingImages, files, options = {}) => {
    const {
        maxImages = MAX_IMAGE_COUNT,
        maxFileBytes = MAX_FILE_BYTES,
        createUrl = (file) => URL.createObjectURL(file),
        revokeUrl = (url) => URL.revokeObjectURL(url),
        createId = createDefaultId,
        canDecode = probeImageUrl
    } = options;
    const getExistingImages = typeof existingImages === 'function'
        ? existingImages
        : () => (existingImages || []);
    const sourceFiles = Array.from(files || []);
    const imageFiles = sourceFiles.filter(isImageFile);
    const sizeValidFiles = imageFiles.filter((file) => (
        typeof file.size !== 'number' || file.size <= maxFileBytes
    ));
    const addedImages = [];
    const unreadableNames = [];
    let cursor = 0;

    while (cursor < sizeValidFiles.length) {
        const availableSlots = Math.max(0, maxImages - getExistingImages().length);
        const needed = availableSlots - addedImages.length;
        if (needed <= 0) break;
        const batch = sizeValidFiles.slice(cursor, cursor + needed);
        cursor += batch.length;

        const probed = await Promise.all(batch.map(async (file) => {
            const url = createUrl(file);
            let readable = false;
            try {
                readable = Boolean(await canDecode(url, file));
            } catch {
                readable = false;
            }
            if (!readable) {
                if (url) revokeUrl(url);
                return { readable: false, name: file?.name || '' };
            }
            return {
                readable: true,
                image: {
                    id: createId(file),
                    file,
                    url
                }
            };
        }));

        for (const entry of probed) {
            if (entry.readable) addedImages.push(entry.image);
            else unreadableNames.push(entry.name);
        }
    }

    const latestImages = getExistingImages();
    const finalAvailableSlots = Math.max(0, maxImages - latestImages.length);
    const acceptedImages = addedImages.slice(0, finalAvailableSlots);
    const overflowImages = addedImages.slice(finalAvailableSlots);
    if (overflowImages.length > 0) {
        releaseImageUrls(overflowImages, revokeUrl);
    }

    return {
        images: [...latestImages, ...acceptedImages],
        addedImages: acceptedImages,
        rejected: {
            nonImage: sourceFiles.length - imageFiles.length,
            tooLarge: imageFiles.length - sizeValidFiles.length,
            unreadable: unreadableNames.length,
            unreadableNames: unreadableNames.filter(Boolean),
            overLimit: (sizeValidFiles.length - cursor) + overflowImages.length
        }
    };
};

export const filterReadableImages = async (images, options = {}) => {
    const {
        revokeUrl = (url) => URL.revokeObjectURL(url),
        canDecode = probeImageUrl
    } = options;

    const probed = await Promise.all((images || []).map(async (image) => {
        let readable = false;
        try {
            readable = Boolean(await canDecode(image.url, image.file));
        } catch {
            readable = false;
        }
        if (!readable) {
            if (image?.url) revokeUrl(image.url);
            return { readable: false, name: image?.file?.name || '' };
        }
        return { readable: true, image };
    }));

    const readableImages = [];
    const unreadableNames = [];
    for (const entry of probed) {
        if (entry.readable) readableImages.push(entry.image);
        else unreadableNames.push(entry.name);
    }

    return {
        images: readableImages,
        unreadable: unreadableNames.length,
        unreadableNames: unreadableNames.filter(Boolean)
    };
};

export const releaseImageUrls = (images, revokeUrl = (url) => URL.revokeObjectURL(url)) => {
    images.forEach((image) => {
        if (image?.url) revokeUrl(image.url);
    });
};

export const removeImage = (images, id, revokeUrl = (url) => URL.revokeObjectURL(url)) => {
    const removedImage = images.find((image) => image.id === id);

    if (removedImage?.url) revokeUrl(removedImage.url);

    return images.filter((image) => image.id !== id);
};
