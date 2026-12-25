import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMAGE_UPLOAD_BYTES, prepareImageForUpload } from '../modules/image-optimization.js';

test('keeps supported images that are already within the upload limit', async () => {
    const image = new Blob(['small image'], { type: 'image/png' });
    assert.equal(await prepareImageForUpload(image), image);
});

test('rejects unsupported image formats before upload', async () => {
    const image = new Blob(['svg'], { type: 'image/svg+xml' });
    await assert.rejects(prepareImageForUpload(image), /JPEG, PNG, or WebP/);
});

test('compresses oversized images to no more than one megabyte', async t => {
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    const originalDocument = globalThis.document;
    globalThis.createImageBitmap = async () => ({
        width: 4000,
        height: 3000,
        close() {}
    });
    globalThis.document = {
        createElement() {
            const canvas = {
                width: 0,
                height: 0,
                getContext() {
                    return {
                        fillRect() {},
                        drawImage() {}
                    };
                },
                toBlob(callback, type, quality) {
                    const size = Math.ceil(this.width * this.height * quality * 0.5);
                    callback(new Blob([new Uint8Array(size)], { type }));
                }
            };
            return canvas;
        }
    };
    t.after(() => {
        if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
        else globalThis.createImageBitmap = originalCreateImageBitmap;
        if (originalDocument === undefined) delete globalThis.document;
        else globalThis.document = originalDocument;
    });

    const image = new File([new Uint8Array(MAX_IMAGE_UPLOAD_BYTES + 1)], 'portrait.png', {
        type: 'image/png'
    });
    const prepared = await prepareImageForUpload(image);
    assert.equal(prepared.type, 'image/jpeg');
    assert.ok(prepared.size <= MAX_IMAGE_UPLOAD_BYTES);
});
