export const MAX_IMAGE_UPLOAD_BYTES = 1_000_000;

const supportedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const compressionQualities = [0.88, 0.76, 0.64, 0.52, 0.4];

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

export async function prepareImageForUpload(file) {
    if (!(file instanceof Blob) || !supportedImageTypes.has(file.type)) {
        throw new Error('Choose a JPEG, PNG, or WebP image.');
    }
    if (file.size <= MAX_IMAGE_UPLOAD_BYTES) return file;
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

        const maxDimension = 2048;
        const initialScale = Math.min(1, maxDimension / Math.max(decodedImage.width, decodedImage.height));
        let width = Math.max(1, Math.round(decodedImage.width * initialScale));
        let height = Math.max(1, Math.round(decodedImage.height * initialScale));
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('This browser could not prepare the image for upload.');

        for (let attempt = 0; attempt < 12; attempt += 1) {
            canvas.width = width;
            canvas.height = height;
            context.fillStyle = '#fff';
            context.fillRect(0, 0, width, height);
            context.drawImage(decodedImage.source, 0, 0, width, height);

            for (const quality of compressionQualities) {
                const blob = await canvasToJpegBlob(canvas, quality);
                if (blob.size <= MAX_IMAGE_UPLOAD_BYTES) {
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
    } finally {
        decodedImage.close();
    }

    throw new Error('This image could not be compressed below 1 MB. Choose a smaller image.');
}
