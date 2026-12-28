import test from 'node:test';
import assert from 'node:assert/strict';
import {
    calculateOrderTotals,
    normalizeOrderItems,
    normalizePhoneNumber,
    priceOrderLines
} from '../order-pricing.js';

test('normalizes selected add-ons and prices their quantity into each line', () => {
    const items = normalizeOrderItems([{
        productId: 'beef-pilau',
        quantity: 2,
        addonIds: ['extra-cheese', 'spicy-sauce']
    }]);
    const [line] = priceOrderLines(items, new Map([['beef-pilau', {
        active: true,
        inStock: true,
        name: 'Beef Pilau',
        price: 18000,
        addons: [
            { id: 'extra-cheese', name: 'Extra cheese', price: 3000 },
            { id: 'spicy-sauce', name: 'Spicy sauce', price: 1000 }
        ]
    }]]));

    assert.deepEqual(items[0].addonIds, ['extra-cheese', 'spicy-sauce']);
    assert.equal(line.unitPrice, 22000);
    assert.equal(line.lineTotal, 44000);
    assert.deepEqual(calculateOrderTotals([line], 5000, 2000), {
        subtotal: 44000,
        deliveryFee: 5000,
        tipAmount: 2000,
        total: 51000
    });
});

test('rejects add-ons missing from the merchant catalog and duplicate selections', () => {
    assert.throws(
        () => normalizeOrderItems([{ productId: 'meal', quantity: 1, addonIds: ['extra', 'extra'] }]),
        /add-on is invalid/
    );
    const items = normalizeOrderItems([{ productId: 'meal', quantity: 1, addonIds: ['unknown'] }]);
    assert.throws(
        () => priceOrderLines(items, new Map([['meal', { active: true, inStock: true, name: 'Meal', price: 1000, addons: [] }]])),
        /no longer available/
    );
});

test('accepts orders without add-ons and normalizes Uganda contact numbers', () => {
    const items = normalizeOrderItems([{ productId: 'meal', quantity: 1 }]);
    const [line] = priceOrderLines(items, new Map([['meal', {
        active: true,
        inStock: true,
        name: 'Meal',
        price: 1000
    }]]));

    assert.equal(line.lineTotal, 1000);
    assert.equal(normalizePhoneNumber('0712 345 678'), '+256712345678');
    assert.equal(normalizePhoneNumber('+256 712 345 678'), '+256712345678');
});

test('checkout rejects stock that is false or not explicitly available', () => {
    const items = normalizeOrderItems([{ productId: 'meal', quantity: 1 }]);
    for (const inStock of [false, undefined]) {
        assert.throws(
            () => priceOrderLines(items, new Map([['meal', {
                active: true,
                ...(inStock === undefined ? {} : { inStock }),
                name: 'Meal',
                price: 1000
            }]])),
            /out of stock/
        );
    }
    assert.equal(priceOrderLines(items, new Map([['meal', {
        active: true,
        inStock: true,
        name: 'Meal',
        price: 1000,
        addons: [{ id: 'free-side', name: 'Free side', price: 0 }]
    }]])).length, 1);
});
