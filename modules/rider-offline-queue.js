const QUEUE_KEY = 'ingofoodRiderStatusQueueV1';
const MAX_QUEUED_UPDATES = 500;
const allowedStatuses = new Set(['arrived', 'picked-up', 'in-transit', 'delivered']);
const orderIdPattern = /^[A-Za-z0-9_-]{1,120}$/;
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readQueue(storage) {
    if (!storage) throw new Error('Offline task storage is not available in this browser.');
    const raw = storage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const queue = JSON.parse(raw);
    if (!Array.isArray(queue) || queue.some(update =>
        !update || !orderIdPattern.test(update.orderId) ||
        !allowedStatuses.has(update.status) ||
        !requestIdPattern.test(update.requestId) ||
        !Number.isSafeInteger(update.createdAt) ||
        (update.cashAmount !== undefined &&
            (!Number.isSafeInteger(update.cashAmount) || update.cashAmount < 0))
    )) {
        throw new Error('Saved offline delivery updates are invalid. Contact dispatch before clearing app data.');
    }
    return queue;
}

function writeQueue(storage, queue) {
    storage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

export function listRiderStatusUpdates(storage = globalThis.localStorage) {
    return readQueue(storage).sort((first, second) => first.createdAt - second.createdAt);
}

export function enqueueRiderStatusUpdate(update, storage = globalThis.localStorage) {
    if (!update || !orderIdPattern.test(update.orderId) ||
        !allowedStatuses.has(update.status) || !requestIdPattern.test(update.requestId) ||
        (update.cashAmount !== undefined &&
            (!Number.isSafeInteger(update.cashAmount) || update.cashAmount < 0))) {
        throw new Error('The offline delivery update is invalid.');
    }
    const queue = readQueue(storage);
    if (queue.some(item => item.requestId === update.requestId)) {
        return { queued: false, count: queue.length };
    }
    if (queue.length >= MAX_QUEUED_UPDATES) {
        throw new Error('The offline task queue is full. Reconnect and sync before updating more deliveries.');
    }
    queue.push({ ...update, createdAt: Date.now() });
    writeQueue(storage, queue);
    return { queued: true, count: queue.length };
}

export async function syncRiderStatusUpdates(sendUpdate, storage = globalThis.localStorage) {
    if (typeof sendUpdate !== 'function') throw new Error('A delivery sync handler is required.');
    let synced = 0;
    for (const update of listRiderStatusUpdates(storage)) {
        await sendUpdate(update);
        const remaining = readQueue(storage).filter(item => item.requestId !== update.requestId);
        writeQueue(storage, remaining);
        synced += 1;
    }
    return { synced, remaining: readQueue(storage).length };
}
