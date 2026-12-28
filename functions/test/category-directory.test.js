import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getActiveCustomerCategories,
    normalizeCategoryInput
} from '../category-directory.js';
import { buildDefaultCustomerCategories } from '../default-categories.js';
import { defaultGlobalMenuItems } from '../default-global-menu-items.js';

test('validates category image paths and supported business mappings', () => {
    assert.deepEqual(normalizeCategoryInput({
        name: 'Food',
        image: 'assets/chicken-biryani.png',
        vendorTypes: ['Restaurant'],
        active: true
    }), {
        name: 'Food',
        nameKey: 'food',
        kind: 'cuisine',
        image: 'assets/chicken-biryani.png',
        vendorTypes: ['Restaurant'],
        businessTypes: ['Restaurant'],
        active: true
    });
    assert.throws(() => normalizeCategoryInput({
        name: 'Invalid',
        image: 'javascript:alert(1)',
        vendorTypes: []
    }), /HTTPS image URL/);
    assert.throws(() => normalizeCategoryInput({
        name: 'Food',
        image: 'assets/chicken-biryani.png',
        vendorTypes: ['Restaurant', 'Restaurant']
    }), /unique business types/);
});

test('one-time category migration includes all customer browse categories and images', () => {
    const categories = buildDefaultCustomerCategories();
    assert.deepEqual(categories.map(category => category.name), [
        'Promotions', 'Restaurant', 'Grocery', 'Pharmacy', 'Retail', 'Bar',
        'Fast Food', 'Chicken', 'Burgers', 'Halal', 'Snacks', 'Grill',
        'Pizza', 'Local Food', 'Desserts', 'Tea & Coffee', 'International',
        'Indians', 'Traditional', 'Seafood', 'Asian', 'Italian', 'Chinese',
        'Alcohol', 'Pasta', 'Bakery', 'Kebab', 'Mexican'
    ]);
    assert.ok(categories.every(category => category.image.startsWith('assets/') && category.active));
});

test('starter global menu includes the recommended first restaurant items', () => {
    assert.deepEqual(defaultGlobalMenuItems.map(item => item.name), [
        'Chicken & Chips',
        'Beef Burger',
        'Chicken Burger',
        'Chips',
        'Fried Chicken',
        'Chicken Wrap',
        'Pizza Slice',
        'Soda'
    ]);
    assert.ok(defaultGlobalMenuItems.every(item =>
        item.image.startsWith('assets/') && item.suggestedPrice > 0
    ));
});

test('customer listing omits inactive categories and preserves configured order', () => {
    const categories = getActiveCustomerCategories([
        { name: 'Later', active: true, order: 3 },
        { name: 'Hidden', active: false, order: 0 },
        { name: 'First', active: true, order: 1 }
    ]);
    assert.deepEqual(categories.map(category => category.name), ['First', 'Later']);
});
