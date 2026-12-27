import test from 'node:test';
import assert from 'node:assert/strict';
import { isCustomerCatalogMerchant } from '../merchant-catalog.js';

test('customer catalog only includes active merchants explicitly marked as real', () => {
    assert.equal(isCustomerCatalogMerchant({ status: 'active', sampleData: false }), true);
    assert.equal(isCustomerCatalogMerchant({ status: 'active', sampleData: true }), false);
    assert.equal(isCustomerCatalogMerchant({ status: 'active' }), false);
    assert.equal(isCustomerCatalogMerchant({ status: 'pending', sampleData: false }), false);
});
