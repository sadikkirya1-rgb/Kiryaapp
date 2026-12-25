import test from 'node:test';
import assert from 'node:assert/strict';
import { canTransitionOrderStatus } from '../order-workflow.js';

test('merchant can accept, prepare, and cancel only before dispatch', () => {
    assert.equal(canTransitionOrderStatus('merchant', 'new', 'preparing'), true);
    assert.equal(canTransitionOrderStatus('merchant', 'preparing', 'ready'), true);
    assert.equal(canTransitionOrderStatus('merchant', 'ready', 'cancelled'), false);
    assert.equal(canTransitionOrderStatus('merchant', 'delivered', 'preparing'), false);
});

test('admin can offer ready orders and riders must follow delivery transitions', () => {
    assert.equal(canTransitionOrderStatus('admin', 'ready', 'offered'), true);
    assert.equal(canTransitionOrderStatus('rider', 'offered', 'accepted'), true);
    assert.equal(canTransitionOrderStatus('rider', 'offered', 'ready'), true);
    assert.equal(canTransitionOrderStatus('rider', 'accepted', 'picked-up'), true);
    assert.equal(canTransitionOrderStatus('rider', 'picked-up', 'in-transit'), true);
    assert.equal(canTransitionOrderStatus('rider', 'in-transit', 'delivered'), true);
    assert.equal(canTransitionOrderStatus('rider', 'ready', 'delivered'), false);
    assert.equal(canTransitionOrderStatus('rider', 'delivered', 'in-transit'), false);
});
