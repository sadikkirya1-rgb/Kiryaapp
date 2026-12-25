const orderTransitions = Object.freeze({
    admin: Object.freeze({
        ready: ['offered']
    }),
    merchant: Object.freeze({
        new: ['preparing', 'cancelled'],
        preparing: ['ready', 'cancelled']
    }),
    rider: Object.freeze({
        offered: ['accepted', 'ready'],
        accepted: ['picked-up'],
        'picked-up': ['in-transit'],
        'in-transit': ['delivered']
    })
});

export function canTransitionOrderStatus(actor, currentStatus, nextStatus) {
    return orderTransitions[actor]?.[currentStatus]?.includes(nextStatus) === true;
}
