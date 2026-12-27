export const DELIVERY_LOCATION_TYPES = Object.freeze([
    'region',
    'district',
    'town',
    'city',
    'landmark'
]);

const parentTypes = Object.freeze({
    region: null,
    district: 'region',
    town: 'district',
    city: 'district',
    landmark: ['town', 'city']
});

export function normalizeDeliveryLocationInput(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('A delivery location is required.');
    }
    const { type } = data;
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const parentId = typeof data.parentId === 'string' ? data.parentId.trim() : '';
    if (!DELIVERY_LOCATION_TYPES.includes(type)) {
        throw new Error('Choose a valid location type.');
    }
    if (!name || name.length > 100 || /[\u0000-\u001f/]/.test(name)) {
        throw new Error('Location names must be 1 to 100 characters and cannot contain slashes.');
    }
    const requiredParent = parentTypes[type];
    if (requiredParent === null ? Boolean(parentId) : !/^[A-Za-z0-9_-]{1,120}$/.test(parentId)) {
        throw new Error('Choose a valid parent location.');
    }
    if (data.active !== undefined && typeof data.active !== 'boolean') {
        throw new Error('Location status must be active or inactive.');
    }
    return { type, name, parentId, active: data.active !== false };
}

export function getRequiredDeliveryLocationParentType(type) {
    return parentTypes[type];
}

export function getActiveDeliveryLocationNodes(nodes) {
    const nodesById = new Map(nodes.map(node => [node.id, node]));
    return nodes.filter(node => {
        let current = node;
        while (current) {
            if (current.active !== true) return false;
            if (!current.parentId) return current.type === 'region';
            current = nodesById.get(current.parentId);
        }
        return false;
    });
}
