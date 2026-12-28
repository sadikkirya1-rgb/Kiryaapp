const itemIdPattern = /^[A-Za-z0-9_-]{1,120}$/;
const addonIdPattern = /^[a-z0-9_-]{1,80}$/;

export function normalizeOrderItems(items) {
    if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
        throw new Error('An order must contain between 1 and 30 menu items.');
    }

    return items.map(item => {
        if (!item || typeof item !== 'object' ||
            typeof item.productId !== 'string' || !itemIdPattern.test(item.productId) ||
            !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 30) {
            throw new Error('A menu item or quantity is invalid.');
        }
        const addonIds = item.addonIds === undefined ? [] : item.addonIds;
        if (!Array.isArray(addonIds) || addonIds.length > 10 ||
            addonIds.some(id => typeof id !== 'string' || !addonIdPattern.test(id)) ||
            new Set(addonIds).size !== addonIds.length) {
            throw new Error('A selected menu add-on is invalid.');
        }
        return {
            productId: item.productId,
            quantity: item.quantity,
            addonIds: [...addonIds].sort()
        };
    });
}

export function priceOrderLines(items, productsById) {
    return items.map(item => {
        const product = productsById.get(item.productId);
        if (!product || product.active !== true || !Number.isSafeInteger(product.price) ||
            product.price < 1 || typeof product.name !== 'string' ||
            !product.name.trim() || product.name.length > 160) {
            throw new Error('A menu item is unavailable or has an invalid price.');
        }
        if (product.inStock !== true) throw new Error('A menu item is out of stock.');

        const catalogAddons = Array.isArray(product.addons) ? product.addons : [];
        const addonLookup = new Map(catalogAddons.map(addon => [addon.id, addon]));
        const addons = item.addonIds.map(id => {
            const addon = addonLookup.get(id);
            if (!addon || typeof addon.name !== 'string' || !addon.name.trim() ||
                !Number.isSafeInteger(addon.price) || addon.price < 0) {
                throw new Error('A selected add-on is no longer available.');
            }
            return { id, name: addon.name, unitPrice: addon.price };
        });
        const addonTotal = addons.reduce((sum, addon) => sum + addon.unitPrice, 0);
        const unitPrice = product.price + addonTotal;
        const lineTotal = unitPrice * item.quantity;
        if (![addonTotal, unitPrice, lineTotal].every(Number.isSafeInteger)) {
            throw new Error('The order total is too large to process.');
        }

        return {
            productId: item.productId,
            name: product.name.trim(),
            baseUnitPrice: product.price,
            addons,
            unitPrice,
            quantity: item.quantity,
            lineTotal
        };
    });
}

export function calculateOrderTotals(lines, deliveryFee, tipAmount) {
    const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
    const total = subtotal + deliveryFee + tipAmount;
    if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(total)) {
        throw new Error('The order total is too large to process.');
    }
    return { subtotal, deliveryFee, tipAmount, total };
}

export function normalizePhoneNumber(phoneNumber) {
    if (typeof phoneNumber !== 'string') return '';
    const value = phoneNumber.trim();
    let digits = value.replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (!value.startsWith('+') && digits.startsWith('0')) digits = `256${digits.slice(1)}`;
    else if (!value.startsWith('+') && !digits.startsWith('256')) digits = `256${digits}`;
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : '';
}
