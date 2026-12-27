import test from 'node:test';
import assert from 'node:assert/strict';
import { getCustomerOrderAuthError } from '../customer-order-auth.js';

test('customer order access accepts signed-in customers and anonymous guests', () => {
    assert.equal(getCustomerOrderAuthError({ token: { role: 'user' } }), null);
    assert.equal(getCustomerOrderAuthError({ token: { firebase: { sign_in_provider: 'anonymous' } } }), null);
});

test('customer order access rejects unauthenticated and staff requests', () => {
    assert.equal(getCustomerOrderAuthError(null), 'unauthenticated');
    assert.equal(getCustomerOrderAuthError({ token: { role: 'merchant' } }), 'permission-denied');
    assert.equal(getCustomerOrderAuthError({ token: { role: 'admin' } }), 'permission-denied');
    assert.equal(getCustomerOrderAuthError({
        token: { role: 'admin', firebase: { sign_in_provider: 'anonymous' } }
    }), 'permission-denied');
});
