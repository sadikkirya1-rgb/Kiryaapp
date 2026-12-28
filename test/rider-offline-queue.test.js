import test from 'node:test';
import assert from 'node:assert/strict';
import {
    enqueueRiderStatusUpdate,
    listRiderStatusUpdates,
    syncRiderStatusUpdates
} from '../modules/rider-offline-queue.js';

function createStorage() {
    const values = new Map();
    return {
        getItem: key => values.get(key) || null,
        setItem: (key, value) => values.set(key, value)
    };
}

const firstUpdate = {
    orderId: 'order-1',
    status: 'arrived',
    requestId: '123e4567-e89b-42d3-a456-426614174000'
};
const secondUpdate = {
    orderId: 'order-1',
    status: 'picked-up',
    requestId: '123e4567-e89b-42d3-a456-426614174001'
};

test('queues rider status transitions once and preserves their order', () => {
    const storage = createStorage();
    assert.equal(enqueueRiderStatusUpdate(firstUpdate, storage).queued, true);
    assert.equal(enqueueRiderStatusUpdate(firstUpdate, storage).queued, false);
    enqueueRiderStatusUpdate(secondUpdate, storage);
    assert.deepEqual(listRiderStatusUpdates(storage).map(update => update.status), ['arrived', 'picked-up']);
});

test('keeps unsent and later updates queued when a sync fails', async () => {
    const storage = createStorage();
    enqueueRiderStatusUpdate(firstUpdate, storage);
    enqueueRiderStatusUpdate(secondUpdate, storage);
    const calls = [];
    await assert.rejects(syncRiderStatusUpdates(async update => {
        calls.push(update.status);
        throw new Error('offline');
    }, storage), /offline/);
    assert.deepEqual(calls, ['arrived']);
    assert.deepEqual(listRiderStatusUpdates(storage).map(update => update.status), ['arrived', 'picked-up']);
});

test('removes only confirmed updates after successful server sync', async () => {
    const storage = createStorage();
    enqueueRiderStatusUpdate(firstUpdate, storage);
    enqueueRiderStatusUpdate(secondUpdate, storage);
    const result = await syncRiderStatusUpdates(async () => {}, storage);
    assert.deepEqual(result, { synced: 2, remaining: 0 });
    assert.deepEqual(listRiderStatusUpdates(storage), []);
});
