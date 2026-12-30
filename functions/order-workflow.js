const orderTransitions = Object.freeze({
    admin: Object.freeze({
        new: ['preparing', 'cancelled'],
        preparing: ['ready', 'cancelled'],
        ready: ['offered', 'cancelled'],
        offered: ['accepted', 'ready', 'cancelled'],
        accepted: ['arrived'],
        arrived: ['picked-up'],
        'picked-up': ['in-transit'],
        'in-transit': ['delivered']
    }),
    merchant: Object.freeze({
        preparing: ['ready', 'cancelled']
    }),
    rider: Object.freeze({
        offered: ['accepted', 'ready'],
        accepted: ['arrived'],
        arrived: ['picked-up'],
        'picked-up': ['in-transit'],
        'in-transit': ['delivered']
    })
});

export function canTransitionOrderStatus(actor, currentStatus, nextStatus) {
    return orderTransitions[actor]?.[currentStatus]?.includes(nextStatus) === true;
}

const adminOverrideTransitions = Object.freeze({
    accept: Object.freeze({ current: 'new', next: 'preparing' }),
    ready: Object.freeze({ current: 'preparing', next: 'ready' }),
    arrived: Object.freeze({ current: 'accepted', next: 'arrived' }),
    'picked-up': Object.freeze({ current: 'arrived', next: 'picked-up' }),
    'in-transit': Object.freeze({ current: 'picked-up', next: 'in-transit' }),
    delivered: Object.freeze({ current: 'in-transit', next: 'delivered' }),
    cancelled: Object.freeze({
        current: ['new', 'preparing', 'ready', 'offered'],
        next: 'cancelled'
    })
});

export function getAdminOverrideStatus(action, currentStatus) {
    if (action === 'accept' && currentStatus === 'preparing') return 'preparing';
    const transition = adminOverrideTransitions[action];
    if (!transition) return null;
    const allowedCurrentStatuses = Array.isArray(transition.current)
        ? transition.current
        : [transition.current];
    if (!allowedCurrentStatuses.includes(currentStatus)) return null;
    return canTransitionOrderStatus('admin', currentStatus, transition.next)
        ? transition.next
        : null;
}
