import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canTransitionOrderStatus,
    getAdminOverrideStatus
} from '../order-workflow.js';

test('merchant cannot accept a new order but can continue preparation', () => {
    assert.equal(canTransitionOrderStatus('merchant', 'new', 'preparing'), false);
    assert.equal(canTransitionOrderStatus('merchant', 'preparing', 'ready'), true);
    assert.equal(canTransitionOrderStatus('merchant', 'preparing', 'cancelled'), true);
    assert.equal(canTransitionOrderStatus('merchant', 'ready', 'cancelled'), false);
    assert.equal(canTransitionOrderStatus('merchant', 'delivered', 'preparing'), false);
});

test('admins can override the permitted workflow steps and riders follow delivery transitions', () => {
    assert.equal(canTransitionOrderStatus('admin', 'ready', 'offered'), true);
    assert.equal(getAdminOverrideStatus('accept', 'new'), 'preparing');
    assert.equal(getAdminOverrideStatus('accept', 'preparing'), 'preparing');
    assert.equal(getAdminOverrideStatus('ready', 'preparing'), 'ready');
    assert.equal(getAdminOverrideStatus('arrived', 'accepted'), 'arrived');
    assert.equal(getAdminOverrideStatus('picked-up', 'arrived'), 'picked-up');
    assert.equal(getAdminOverrideStatus('in-transit', 'picked-up'), 'in-transit');
    assert.equal(getAdminOverrideStatus('delivered', 'in-transit'), 'delivered');
    assert.equal(getAdminOverrideStatus('cancelled', 'ready'), 'cancelled');
    assert.equal(getAdminOverrideStatus('cancelled', 'offered'), 'cancelled');
    assert.equal(getAdminOverrideStatus('cancelled', 'in-transit'), null);
    assert.equal(getAdminOverrideStatus('delivered', 'ready'), null);
    assert.equal(canTransitionOrderStatus('rider', 'offered', 'accepted'), true);
    assert.equal(canTransitionOrderStatus('rider', 'offered', 'ready'), true);
    assert.equal(canTransitionOrderStatus('rider', 'accepted', 'arrived'), true);
    assert.equal(canTransitionOrderStatus('rider', 'arrived', 'picked-up'), true);
    assert.equal(canTransitionOrderStatus('rider', 'picked-up', 'in-transit'), true);
    assert.equal(canTransitionOrderStatus('rider', 'in-transit', 'delivered'), true);
    assert.equal(canTransitionOrderStatus('rider', 'ready', 'delivered'), false);
    assert.equal(canTransitionOrderStatus('rider', 'delivered', 'in-transit'), false);
});
