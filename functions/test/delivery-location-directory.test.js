import test from 'node:test';
import assert from 'node:assert/strict';
import {
    getActiveDeliveryLocationNodes,
    getRequiredDeliveryLocationParentType,
    normalizeDeliveryLocationInput
} from '../delivery-location-directory.js';
import { buildDefaultDeliveryLocationNodes } from '../default-delivery-locations.js';

test('validates cloud location names, hierarchy types, and status', () => {
    assert.deepEqual(normalizeDeliveryLocationInput({
        type: 'landmark',
        name: 'Mbale SS',
        parentId: 'mbale-city',
        active: false
    }), {
        type: 'landmark',
        name: 'Mbale SS',
        parentId: 'mbale-city',
        active: false
    });
    assert.equal(getRequiredDeliveryLocationParentType('landmark').includes('city'), true);
    assert.throws(() => normalizeDeliveryLocationInput({
        type: 'district',
        name: 'Mbale District',
        parentId: ''
    }), /parent location/);
    assert.throws(() => normalizeDeliveryLocationInput({
        type: 'region',
        name: 'Eastern/Western',
        parentId: ''
    }), /cannot contain slashes/);
});

test('one-time cloud migration includes every prior default location record', () => {
    const nodes = buildDefaultDeliveryLocationNodes();
    assert.equal(nodes.length, 60);
    assert.deepEqual(
        Object.fromEntries(['region', 'district', 'town', 'city', 'landmark'].map(type => [
            type,
            nodes.filter(node => node.type === type).length
        ])),
        { region: 4, district: 12, town: 3, city: 9, landmark: 32 }
    );
    assert.ok(nodes.every(node => node.active && node.id && node.parentId !== undefined));
});

test('customer location listing excludes inactive and orphaned descendants', () => {
    const locations = getActiveDeliveryLocationNodes([
        { id: 'region', type: 'region', name: 'Eastern', parentId: '', active: true },
        { id: 'district', type: 'district', name: 'Mbale District', parentId: 'region', active: true },
        { id: 'city', type: 'city', name: 'Mbale City', parentId: 'district', active: true },
        { id: 'landmark', type: 'landmark', name: 'Market', parentId: 'city', active: true },
        { id: 'disabled', type: 'town', name: 'Hidden Town', parentId: 'district', active: false },
        { id: 'orphan', type: 'city', name: 'Orphan City', parentId: 'missing', active: true }
    ]);

    assert.deepEqual(locations.map(location => location.id), ['region', 'district', 'city', 'landmark']);
});
