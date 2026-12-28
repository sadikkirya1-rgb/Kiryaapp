export const CATEGORY_BUSINESS_TYPES = Object.freeze([
    'Restaurant',
    'Grocery',
    'Groceries',
    'Retail',
    'Pharmacy',
    'Bar',
    'Other'
]);

export function normalizeCategoryInput(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('A category is required.');
    }
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const image = typeof data.image === 'string' ? data.image.trim() : '';
    const vendorTypes = data.vendorTypes === undefined ? [] : data.vendorTypes;
    if (!name || name.length > 60 || /[\u0000-\u001f/]/.test(name)) {
        throw new Error('Category names must be 1 to 60 characters and cannot contain slashes.');
    }
    if (!isValidCategoryImage(image)) {
        throw new Error('Use a secure HTTPS image URL or an image file under assets/.');
    }
    if (!Array.isArray(vendorTypes) || vendorTypes.length > CATEGORY_BUSINESS_TYPES.length ||
        vendorTypes.some(type => !CATEGORY_BUSINESS_TYPES.includes(type)) ||
        new Set(vendorTypes).size !== vendorTypes.length) {
        throw new Error('Choose valid, unique business types for this category.');
    }
    if (data.active !== undefined && typeof data.active !== 'boolean') {
        throw new Error('Category status must be active or inactive.');
    }
    const kind = ['business', 'cuisine', 'special'].includes(data.kind) ? data.kind : 'cuisine';
    if (kind === 'business') {
        const allowedBusinessTypes = ['Restaurant', 'Grocery', 'Pharmacy', 'Retail', 'Bar'];
        if (vendorTypes.length !== 1 || !allowedBusinessTypes.includes(vendorTypes[0])) {
            throw new Error('A store category must map to exactly one of: Restaurant, Grocery, Pharmacy, Retail, or Bar.');
        }
    }
    return {
        name,
        nameKey: name.normalize('NFKC').toLocaleLowerCase(),
        icon: typeof data.icon === 'string' && data.icon.trim() ? data.icon.trim().slice(0, 16) : '🏷️',
        kind,
        image,
        vendorTypes,
        businessTypes: vendorTypes,
        active: data.active !== false
    };
}

function isValidCategoryImage(value) {
    if (!value || value.length > 2048) return false;
    let url;
    try {
        url = new URL(value);
    } catch (error) {
        if (!(error instanceof TypeError)) throw error;
    }
    if (url) return url.protocol === 'https:' && !url.username && !url.password && !url.port;
    const assetPath = value.replace(/^\/+/, '');
    return assetPath.startsWith('assets/') &&
        !assetPath.split('/').includes('..') &&
        /^assets\/[\w./-]+\.(?:avif|gif|jpe?g|png|webp|svg)$/i.test(assetPath);
}

export function getActiveCustomerCategories(categories) {
    return categories
        .filter(category => category.active === true)
        .sort((first, second) =>
            (Number(first.order) || 0) - (Number(second.order) || 0) ||
            first.name.localeCompare(second.name)
        );
}
