import test from 'node:test';
import assert from 'node:assert/strict';
import {
    computeCartSummary,
    formatCurrency,
    getCartItemTotal,
    getCartItemUnitPrice
} from '../modules/cartHelpers.js';

test('cart item prices include all add-ons and multiply by quantity', () => {
    const item = {
        basePrice: '12000',
        quantity: '3',
        addons: [{ price: '1500' }, { price: 2500 }]
    };

    assert.equal(getCartItemUnitPrice(item), 16000);
    assert.equal(getCartItemTotal(item), 48000);
});

test('cart summary totals mixed string and numeric prices consistently', () => {
    const summary = computeCartSummary([
        { basePrice: '12000', quantity: '3', addons: [{ price: '1500' }, { price: 2500 }] },
        { basePrice: 500, quantity: 2, addons: [] }
    ]);

    assert.deepEqual(summary, { itemCount: 5, subtotal: 49000, total: 49000 });
    assert.equal(formatCurrency(summary.total), 'UGX 49000.00');
});
