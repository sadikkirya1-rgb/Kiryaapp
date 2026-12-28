export const MAX_IMAGE_UPLOAD_BYTES = 1_000_000;

const supportedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const compressionQualities = [0.8, 0.72, 0.64, 0.56, 0.48, 0.4];

function canvasToJpegBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (!blob) {
                reject(new Error('The image could not be compressed in this browser.'));
                return;
            }
            resolve(blob);
        }, 'image/jpeg', quality);
    });
}

async function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(file);
        return {
            source: bitmap,
            width: bitmap.width,
            height: bitmap.height,
            close: () => bitmap.close?.()
        };
    }

    if (typeof Image !== 'function' || typeof URL.createObjectURL !== 'function') {
        throw new Error('This browser cannot resize images. Try a smaller image or another browser.');
    }

    const objectUrl = URL.createObjectURL(file);
    try {
        const image = new Image();
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('The selected image could not be opened for compression.'));
            image.src = objectUrl;
        });
        return {
            source: image,
            width: image.naturalWidth,
            height: image.naturalHeight,
            close: () => URL.revokeObjectURL(objectUrl)
        };
    } catch (error) {
        URL.revokeObjectURL(objectUrl);
        throw error;
    }
}

export async function prepareImageForUpload(file, options = {}) {
    if (!(file instanceof Blob) || !supportedImageTypes.has(file.type)) {
        throw new Error('Choose a JPEG, PNG, or WebP image.');
    }
    const maxDimension = Number.isSafeInteger(options.maxDimension) && options.maxDimension > 0
        ? options.maxDimension
        : 1080;
    const aspectRatio = Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
        ? options.aspectRatio
        : null;
    const targetBytes = Number.isSafeInteger(options.targetBytes) && options.targetBytes > 0
        ? Math.min(options.targetBytes, MAX_IMAGE_UPLOAD_BYTES)
        : MAX_IMAGE_UPLOAD_BYTES;
    if (file.size <= MAX_IMAGE_UPLOAD_BYTES && options.forceResize !== true) return file;
    let decodedImage;
    try {
        decodedImage = await decodeImage(file);
    } catch (error) {
        throw new Error('The selected image could not be opened for compression.', { cause: error });
    }

    try {
        if (!decodedImage.width || !decodedImage.height) {
            throw new Error('The selected image has invalid dimensions.');
        }

        let sourceX = 0;
        let sourceY = 0;
        let sourceWidth = decodedImage.width;
        let sourceHeight = decodedImage.height;
        if (aspectRatio && sourceWidth / sourceHeight > aspectRatio) {
            sourceWidth = sourceHeight * aspectRatio;
            sourceX = (decodedImage.width - sourceWidth) / 2;
        } else if (aspectRatio && sourceWidth / sourceHeight < aspectRatio) {
            sourceHeight = sourceWidth / aspectRatio;
            sourceY = (decodedImage.height - sourceHeight) / 2;
        }
        const initialScale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
        let width = Math.max(1, Math.round(decodedImage.width * initialScale));
        let height = Math.max(1, Math.round(decodedImage.height * initialScale));
        if (aspectRatio) {
            width = Math.max(1, Math.round(sourceWidth * initialScale));
            height = Math.max(1, Math.round(sourceHeight * initialScale));
        }
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('This browser could not prepare the image for upload.');

        let bestFit;
        for (let attempt = 0; attempt < 12; attempt += 1) {
            canvas.width = width;
            canvas.height = height;
            context.fillStyle = '#fff';
            context.fillRect(0, 0, width, height);
            if (aspectRatio) {
                context.drawImage(decodedImage.source, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
            } else {
                context.drawImage(decodedImage.source, 0, 0, width, height);
            }

            for (const quality of compressionQualities) {
                const blob = await canvasToJpegBlob(canvas, quality);
                if (blob.size <= MAX_IMAGE_UPLOAD_BYTES) bestFit = blob;
                if (blob.size <= targetBytes) {
                    const baseName = file.name?.replace(/\.[^.]+$/, '') || 'image';
                    return new File([blob], `${baseName}.jpg`, {
                        type: 'image/jpeg',
                        lastModified: Date.now()
                    });
                }
            }

            width = Math.max(1, Math.floor(width * 0.75));
            height = Math.max(1, Math.floor(height * 0.75));
        }
        if (bestFit) {
            const baseName = file.name?.replace(/\.[^.]+$/, '') || 'image';
            return new File([bestFit], `${baseName}.jpg`, {
                type: 'image/jpeg',
                lastModified: Date.now()
            });
        }
    } finally {
        decodedImage.close();
    }

    throw new Error('This image could not be compressed below 1 MB. Choose a smaller image.');
}
