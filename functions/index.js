import { createHash, randomBytes } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/logger';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { getCustomerOrderAuthError } from './customer-order-auth.js';
import { buildDefaultCustomerCategories } from './default-categories.js';
import { buildDefaultDeliveryLocationNodes } from './default-delivery-locations.js';
import { defaultGlobalMenuItems } from './default-global-menu-items.js';
import {
    calculateOrderTotals,
    normalizeOrderItems,
    normalizePhoneNumber,
    priceOrderLines
} from './order-pricing.js';
import { isCustomerCatalogMerchant } from './merchant-catalog.js';
import {
    getActiveCustomerCategories,
    normalizeCategoryInput
} from './category-directory.js';
import {
    getActiveDeliveryLocationNodes,
    getRequiredDeliveryLocationParentType,
    normalizeDeliveryLocationInput
} from './delivery-location-directory.js';
import {
    canTransitionOrderStatus,
    getAdminOverrideStatus
} from './order-workflow.js';

if (getApps().length === 0) initializeApp();

const region = 'africa-south1';
const schedulerRegion = 'europe-west1';
const roles = ['user', 'rider', 'merchant', 'admin'];
const appUpdateTopic = 'ingofood_app_updates';
const marketingTopic = 'ingofood_marketing';
const roleTopics = roles.map(role => `ingofood_role_${role}`);
const allTopics = [appUpdateTopic, marketingTopic, ...roleTopics];
const appUrl = 'https://ingofood.web.app';
const initialAdminEmail = 'sadikkirya@gmail.com';
const deliveryLocationCollection = 'deliveryLocationDirectory';
const categoryCollection = 'global_categories';
const adminPermissionNames = ['dashboard', 'orders', 'riders', 'merchants', 'users', 'payouts', 'settings', 'audit', 'promotions'];

async function uploadMenuImage(merchantId, itemId, dataUrl) {
    if (typeof dataUrl !== 'string' || dataUrl.length > 250_000) {
        throw new HttpsError('invalid-argument', 'The compressed menu photo is too large.');
    }
    const match = dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) throw new HttpsError('invalid-argument', 'Menu photos must be compressed JPEG images.');
    const image = Buffer.from(match[1], 'base64');
    if (image.length < 1 || image.length > 150_000) {
        throw new HttpsError('invalid-argument', 'Menu photos must be no larger than 150 KB.');
    }

    const token = randomBytes(16).toString('hex');
    const path = `menu-images/${merchantId}/${itemId}-${token}.jpg`;
    const bucket = getStorage().bucket();
    await bucket.file(path).save(image, {
        resumable: false,
        metadata: {
            contentType: 'image/jpeg',
            metadata: { firebaseStorageDownloadTokens: token }
        }
    });
    await writeAdminAudit(db, request, 'order_override', orderId, {
        action,
        status: result.status || '',
        reason: typeof request.data?.reason === 'string' ? request.data.reason : ''
    });
    return {
        path,
        url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
    };
}

async function uploadGlobalMenuImage(itemId, dataUrl) {
    if (!dataUrl) return null;
    if (typeof dataUrl !== 'string' || dataUrl.length > 1_200_000) {
        throw new HttpsError('invalid-argument', 'The compressed menu photo is too large.');
    }
    const match = dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) throw new HttpsError('invalid-argument', 'Menu photos must be compressed JPEG images.');
    const image = Buffer.from(match[1], 'base64');
    if (image.length < 1 || image.length > 900_000) {
        throw new HttpsError('invalid-argument', 'Menu photos must be no larger than 900 KB.');
    }
    const token = randomBytes(16).toString('hex');
    const path = `global-menu-images/${itemId}-${token}.jpg`;
    const bucket = getStorage().bucket();
    await bucket.file(path).save(image, {
        resumable: false,
        metadata: {
            contentType: 'image/jpeg',
            metadata: { firebaseStorageDownloadTokens: token }
        }
    });
    await writeAdminAudit(db, request, 'order_dispatched', orderId, {
        riderUid,
        status: result.status || 'offered'
    });
    return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

async function uploadMerchantBrandImage(merchantId, kind, dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl) return null;
    if (dataUrl.length > 1_200_000) {
        throw new HttpsError('invalid-argument', 'The store image is too large.');
    }
    if (!['profile', 'cover'].includes(kind)) {
        throw new HttpsError('invalid-argument', 'Choose a valid store image type.');
    }
    const match = dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) throw new HttpsError('invalid-argument', 'Store images must be compressed JPEG images.');
    const image = Buffer.from(match[1], 'base64');
    if (image.length < 1 || image.length > 900_000) {
        throw new HttpsError('invalid-argument', 'Store images must be no larger than 900 KB.');
    }
    const token = randomBytes(16).toString('hex');
    const path = `merchant-brand-images/${merchantId}/${kind}-${randomBytes(8).toString('hex')}.jpg`;
    const bucket = getStorage().bucket();
    await bucket.file(path).save(image, {
        resumable: false,
        metadata: {
            contentType: 'image/jpeg',
            metadata: { firebaseStorageDownloadTokens: token, merchantId, kind }
        }
    });
    return {
        path,
        url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`
    };
}

export const getPlatformSettings = onCall({ region, maxInstances: 5 }, async request => {
    const snapshot = await getFirestore().collection('configuration').doc('platform').get();
    const settings = snapshot.data() || {};
    return {
        settings: {
            deliveryFee: Number.isSafeInteger(settings.deliveryFee) && settings.deliveryFee >= 0 ? settings.deliveryFee : 0,
            minimumOrder: Number.isSafeInteger(settings.minimumOrder) && settings.minimumOrder >= 0 ? settings.minimumOrder : 0,
            requireRiderVerification: settings.requireRiderVerification !== false
        },
        updatedAt: timestampToIso(settings.updatedAt),
        updatedByName: typeof settings.updatedByName === 'string' ? settings.updatedByName : ''
    };
});

export const savePlatformSettings = onCall({ region, maxInstances: 5 }, async request => {
    const administrator = await requireAdminPermission(request, 'settings');
    const data = request.data || {};
    const deliveryFee = data.deliveryFee;
    const minimumOrder = data.minimumOrder;
    const requireRiderVerification = data.requireRiderVerification;
    if (!Number.isSafeInteger(deliveryFee) || deliveryFee < 0 || deliveryFee > 1000000 ||
        !Number.isSafeInteger(minimumOrder) || minimumOrder < 0 || minimumOrder > 10000000 ||
        typeof requireRiderVerification !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Enter valid platform fee, minimum-order, and rider-verification settings.');
    }
    await getFirestore().collection('configuration').doc('platform').set({
        deliveryFee,
        minimumOrder,
        requireRiderVerification,
        updatedByUid: request.auth.uid,
        updatedByName: administrator.displayName || '',
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    await writeAdminAudit(getFirestore(), request, 'platform_settings_saved', 'configuration/platform', {
        deliveryFee, minimumOrder, requireRiderVerification
    });
    return { deliveryFee, minimumOrder, requireRiderVerification };
});

function normalizeDeliveryLocationNodeSnapshot(snapshot) {
    const node = snapshot.data();
    return {
        id: snapshot.id,
        type: node.type,
        name: node.name,
        parentId: node.parentId,
        active: node.active === true
    };
}

function getKampalaDateTime(date = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Kampala',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date).map(part => [part.type, part.value]));
    return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${parts.hour}:${parts.minute}`
    };
}

function getKampalaDateKey(date = new Date()) {
    return getKampalaDateTime(date).date;
}

function getKampalaDisplayDateKey(date = new Date()) {
    const [year, month, day] = getKampalaDateKey(date).split('-');
    return `${day}${month}${year}`;
}

function getOrderQueueFields(status) {
    const queue = {
        new: { queueType: 'merchant_prep', queueOwner: 'merchant', queueLabel: 'Merchant prep', queueNextAction: 'Accept / start preparation', queueSlaMinutes: 15 },
        preparing: { queueType: 'merchant_prep', queueOwner: 'merchant', queueLabel: 'Merchant prep', queueNextAction: 'Mark ready', queueSlaMinutes: 30 },
        ready: { queueType: 'rider_offer', queueOwner: 'system', queueLabel: 'Rider offer', queueNextAction: 'Dispatch rider', queueSlaMinutes: 15 },
        offered: { queueType: 'rider_offer', queueOwner: 'system', queueLabel: 'Rider offer', queueNextAction: 'Await rider response', queueSlaMinutes: 10 },
        accepted: { queueType: 'rider_task', queueOwner: 'rider', queueLabel: 'Rider task', queueNextAction: 'Arrived at store', queueSlaMinutes: 15 },
        arrived: { queueType: 'rider_task', queueOwner: 'rider', queueLabel: 'Rider task', queueNextAction: 'Confirm pickup', queueSlaMinutes: 15 },
        'picked-up': { queueType: 'rider_task', queueOwner: 'rider', queueLabel: 'Rider task', queueNextAction: 'Start delivery', queueSlaMinutes: 15 },
        'in-transit': { queueType: 'rider_task', queueOwner: 'rider', queueLabel: 'Rider task', queueNextAction: 'Mark delivered', queueSlaMinutes: 45 },
        delivered: { queueType: 'completed', queueOwner: 'system', queueLabel: 'Completed', queueNextAction: 'Closed', queueSlaMinutes: null },
        cancelled: { queueType: 'completed', queueOwner: 'system', queueLabel: 'Closed', queueNextAction: 'Closed', queueSlaMinutes: null },
        failed: { queueType: 'admin_exception', queueOwner: 'admin', queueLabel: 'Admin exception', queueNextAction: 'Review exception', queueSlaMinutes: 15 }
    }[status] || { queueType: 'admin_exception', queueOwner: 'admin', queueLabel: 'Admin exception', queueNextAction: 'Review exception', queueSlaMinutes: 15 };
    return { ...queue, queueEnteredAt: FieldValue.serverTimestamp(), queueVersion: 1 };
}

function getOrderCreatedDateKey(order) {
    const createdAt = order?.createdAt?.toDate?.() || (order?.createdAt ? new Date(order.createdAt) : null);
    return createdAt && !Number.isNaN(createdAt.getTime())
        ? getKampalaDateKey(createdAt)
        : getKampalaDateKey();
}

function updateDailyOrderAggregate(transaction, db, dateKey, deltas = {}) {
    const ref = db.collection('analyticsDaily').doc(dateKey);
    const fields = {
        timezone: 'Africa/Kampala',
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp()
    };
    for (const [key, value] of Object.entries(deltas)) {
        if (key.startsWith('statusCounts.')) fields[key] = FieldValue.increment(value);
        else if (['ordersCreated', 'deliveredOrders', 'cancelledOrders', 'deliveredRevenue', 'averageOrderValue'].includes(key)) {
            fields[key] = FieldValue.increment(value);
        }
    }
    transaction.set(ref, fields, { merge: true });
}

function updateOrderStatusAggregate(transaction, db, order, nextStatus) {
    const createdDate = getOrderCreatedDateKey(order);
    const previousStatus = String(order.status || 'new');
    if (previousStatus !== nextStatus) {
        updateDailyOrderAggregate(transaction, db, createdDate, {
            [`statusCounts.${previousStatus}`]: -1,
            [`statusCounts.${nextStatus}`]: 1
        });
    }

    if (nextStatus === 'delivered' && previousStatus !== 'delivered') {
        updateDailyOrderAggregate(transaction, db, getKampalaDateKey(), {
            deliveredOrders: 1,
            deliveredRevenue: Number(order.total) || 0
        });
    }

}

export const recordConversionEvent = onCall({ region, maxInstances: 10 }, async request => {
    if (!request.auth?.uid) {
        throw new HttpsError('unauthenticated', 'A Firebase session is required for analytics.');
    }
    const event = String(request.data?.event || '');
    const supportedEvents = [
        'app_opened', 'merchant_viewed', 'menu_viewed', 'cart_add',
        'checkout_started', 'order_created', 'payment_completed',
        'order_delivered', 'repeat_order'
    ];
    if (!supportedEvents.includes(event)) {
        throw new HttpsError('invalid-argument', 'Unsupported conversion event.');
    }
    const details = request.data?.details && typeof request.data.details === 'object'
        ? request.data.details
        : {};
    const db = getFirestore();
    const dateKey = getKampalaDateKey();
    await db.runTransaction(async transaction => {
        const eventRef = db.collection('analyticsEvents').doc();
        transaction.create(eventRef, {
            event,
            uid: request.auth.uid,
            role: request.auth.token.role || 'user',
            details,
            createdAt: FieldValue.serverTimestamp()
        });
        const dailyRef = db.collection('analyticsDaily').doc(dateKey);
        transaction.set(dailyRef, {
            timezone: 'Africa/Kampala',
            updatedAt: FieldValue.serverTimestamp(),
            [`conversionCounts.${event}`]: FieldValue.increment(1)
        }, { merge: true });
    });
    return { event, recorded: true };
});

function isMerchantOpenNow(orderingOpen, specialHours) {
    if (orderingOpen !== true) return false;
    if (!specialHours) return true;
    if (specialHours.closed === true) return false;
    const { time } = getKampalaDateTime();
    return typeof specialHours.open === 'string' &&
        typeof specialHours.close === 'string' &&
        specialHours.open <= time && time < specialHours.close;
}

async function ensureDeliveryLocationDirectorySeeded(db) {
    const nodesRef = db.collection(deliveryLocationCollection);
    const seedRef = db.collection('configuration').doc('deliveryLocationDirectory');
    return db.runTransaction(async transaction => {
        const [seedSnapshot, existingNodes] = await Promise.all([
            transaction.get(seedRef),
            transaction.get(nodesRef.limit(1))
        ]);
        if (seedSnapshot.exists) return { initialized: false };
        if (!existingNodes.empty) {
            transaction.create(seedRef, {
                initialized: true,
                source: 'existing-cloud-location-directory',
                initializedAt: FieldValue.serverTimestamp()
            });
            return { initialized: false };
        }
        const nodes = buildDefaultDeliveryLocationNodes();
        transaction.create(seedRef, {
            initialized: true,
            source: 'legacy-location-directory-migration',
            locationCount: nodes.length,
            initializedAt: FieldValue.serverTimestamp()
        });
        nodes.forEach(node => transaction.create(nodesRef.doc(node.id), {
            ...node,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        }));
        return { initialized: true, count: nodes.length };
    });
}

export const listCustomerDeliveryLocations = onCall({ region, maxInstances: 5 }, async () => {
    const db = getFirestore();
    await ensureDeliveryLocationDirectorySeeded(db);
    const snapshot = await db.collection(deliveryLocationCollection).get();
    const nodes = snapshot.docs.map(normalizeDeliveryLocationNodeSnapshot);
    return { locations: getActiveDeliveryLocationNodes(nodes) };
});

export const listAdminDeliveryLocations = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    const snapshot = await getFirestore().collection(deliveryLocationCollection).get();
    return { locations: snapshot.docs.map(normalizeDeliveryLocationNodeSnapshot) };
});

export const initializeDeliveryLocationDirectory = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    return ensureDeliveryLocationDirectorySeeded(getFirestore());
});

export const saveDeliveryLocation = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    let input;
    try {
        input = normalizeDeliveryLocationInput(request.data);
    } catch (error) {
        throw new HttpsError('invalid-argument', error.message);
    }
    const id = request.data?.id;
    if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id))) {
        throw new HttpsError('invalid-argument', 'A valid location ID is required.');
    }
    const db = getFirestore();
    const nodesRef = db.collection(deliveryLocationCollection);
    const nodeRef = id ? nodesRef.doc(id) : nodesRef.doc();
    await db.runTransaction(async transaction => {
        const siblingTypes = input.type === 'town' || input.type === 'city'
            ? ['town', 'city']
            : [input.type];
        const [existingSnapshot, ...siblingSnapshots] = await Promise.all([
            transaction.get(nodeRef),
            ...siblingTypes.map(type =>
                transaction.get(nodesRef.where('type', '==', type).where('parentId', '==', input.parentId))
            )
        ]);
        if (id && !existingSnapshot.exists) throw new HttpsError('not-found', 'This location no longer exists.');
        if (existingSnapshot.exists && existingSnapshot.data().type !== input.type) {
            throw new HttpsError('failed-precondition', 'A location cannot be changed to a different type.');
        }
        const requiredParentType = getRequiredDeliveryLocationParentType(input.type);
        if (requiredParentType) {
            const parentSnapshot = await transaction.get(nodesRef.doc(input.parentId));
            const parent = parentSnapshot.data();
            const allowedParentTypes = Array.isArray(requiredParentType) ? requiredParentType : [requiredParentType];
            if (!parentSnapshot.exists || !allowedParentTypes.includes(parent.type)) {
                throw new HttpsError('failed-precondition', 'Choose a valid parent location.');
            }
        }
        const duplicate = siblingSnapshots.flatMap(snapshot => snapshot.docs).some(document =>
            document.id !== nodeRef.id &&
            String(document.data().name || '').trim().toLocaleLowerCase() === input.name.toLocaleLowerCase()
        );
        if (duplicate) throw new HttpsError('already-exists', 'A location with this name already exists under that parent.');
        transaction.set(nodeRef, {
            ...input,
            updatedAt: FieldValue.serverTimestamp(),
            ...(!existingSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
        }, { merge: true });
    });
    return { location: { id: nodeRef.id, ...input } };
});

export const setDeliveryLocationStatus = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    const { id, active } = request.data || {};
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || typeof active !== 'boolean') {
        throw new HttpsError('invalid-argument', 'A valid location ID and status are required.');
    }
    const nodeRef = getFirestore().collection(deliveryLocationCollection).doc(id);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(nodeRef);
        if (!snapshot.exists) throw new HttpsError('not-found', 'This location no longer exists.');
        transaction.update(nodeRef, { active, updatedAt: FieldValue.serverTimestamp() });
    });
    await writeAdminAudit(getFirestore(), request, 'delivery_location_status_changed', id, { active });
    return { id, active };
});

export const deleteDeliveryLocation = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    const id = request.data?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
        throw new HttpsError('invalid-argument', 'A valid location ID is required.');
    }
    const db = getFirestore();
    const nodesRef = db.collection(deliveryLocationCollection);
    const nodeRef = nodesRef.doc(id);
    await db.runTransaction(async transaction => {
        const [snapshot, children] = await Promise.all([
            transaction.get(nodeRef),
            transaction.get(nodesRef.where('parentId', '==', id).limit(1))
        ]);
        if (!snapshot.exists) throw new HttpsError('not-found', 'This location no longer exists.');
        if (!children.empty) {
            throw new HttpsError('failed-precondition', 'Delete or move this location’s child records first.');
        }
        transaction.delete(nodeRef);
    });
    return { id, deleted: true };
});

function normalizeCategorySnapshot(snapshot) {
    const category = snapshot.data();
    return {
        id: snapshot.id,
        name: String(category.name || ''),
        kind: ['business', 'cuisine', 'special'].includes(category.kind)
            ? category.kind
            : (snapshot.id === 'promotions' ? 'special'
                : ['restaurant','grocery','pharmacy','retail','bar'].includes(snapshot.id) ? 'business'
                    : 'cuisine'),
        image: String(category.image || ''),
        vendorTypes: Array.isArray(category.vendorTypes) ? category.vendorTypes : [],
        businessTypes: Array.isArray(category.businessTypes)
            ? category.businessTypes
            : (Array.isArray(category.vendorTypes) ? category.vendorTypes : []),
        active: category.active === true,
        order: Number.isSafeInteger(category.order) ? category.order : 0
    };
}

async function ensureDefaultCategoriesSeeded(db) {
    const categoriesRef = db.collection(categoryCollection);
    const seedRef = db.collection('configuration').doc('customerCategories');
    return db.runTransaction(async transaction => {
        const [seedSnapshot, existingCategories] = await Promise.all([
            transaction.get(seedRef),
            transaction.get(categoriesRef.limit(1))
        ]);
        const categories = buildDefaultCustomerCategories();
        if (!existingCategories.empty) {
            transaction.set(seedRef, {
                initialized: true,
                source: 'existing-cloud-categories',
                categoryCount: categories.length,
                initializedAt: FieldValue.serverTimestamp()
            }, { merge: true });
            categories.forEach(category => {
                transaction.set(categoriesRef.doc(category.id), {
                    name: category.name,
                    nameKey: category.nameKey,
                    kind: category.kind,
                    image: category.image,
                    vendorTypes: category.vendorTypes,
                    businessTypes: category.vendorTypes,
                    active: true,
                    order: category.order,
                    icon: FieldValue.delete()
                }, { merge: true });
            });
            return { initialized: false };
        }
        transaction.set(seedRef, {
            initialized: true,
            source: 'legacy-category-migration',
            categoryCount: categories.length,
            initializedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        categories.forEach(category => {
            const { id, ...data } = category;
            transaction.create(categoriesRef.doc(id), {
                ...data,
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });
        });
        return { initialized: true, count: categories.length };
    });
}

async function ensureDefaultGlobalMenuItemsSeeded(db) {
    const collection = db.collection('globalMenuItems');
    return db.runTransaction(async transaction => {
        const existingItems = await transaction.get(collection.limit(500));
        const existingIds = new Set(existingItems.docs.map(document => document.id));
        let added = 0;
        defaultGlobalMenuItems.forEach(item => {
            if (existingIds.has(item.id)) return;
            transaction.set(collection.doc(item.id), {
                name: item.name,
                nameKey: item.name.toLocaleLowerCase(),
                category: item.category,
                categoryId: item.category.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
                description: item.description,
                image: item.image,
                emoji: '🍽️',
                suggestedPrice: item.suggestedPrice,
                addons: item.addons,
                active: true,
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            }, { merge: true });
            added += 1;
        });
        return { initialized: added > 0, count: added };
    });
}

export const listCustomerCategories = onCall({ region, maxInstances: 5 }, async () => {
    const db = getFirestore();
    await ensureDefaultCategoriesSeeded(db);
    const snapshot = await db.collection(categoryCollection).get();
    const categories = snapshot.docs.map(normalizeCategorySnapshot);
    return { categories: getActiveCustomerCategories(categories) };
});

export const listAdminCategories = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    const snapshot = await getFirestore().collection(categoryCollection).get();
    return { categories: snapshot.docs.map(normalizeCategorySnapshot) };
});

export const initializeCategoryDirectory = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    return ensureDefaultCategoriesSeeded(getFirestore());
});

export const saveCategory = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    let category;
    try {
        category = normalizeCategoryInput(request.data);
    } catch (error) {
        throw new HttpsError('invalid-argument', error.message);
    }
    const id = request.data?.id;
    if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id))) {
        throw new HttpsError('invalid-argument', 'A valid category ID is required.');
    }
    const db = getFirestore();
    const categoriesRef = db.collection(categoryCollection);
    const categoryRef = id ? categoriesRef.doc(id) : categoriesRef.doc();
    await db.runTransaction(async transaction => {
        const [existingSnapshot, duplicateSnapshot] = await Promise.all([
            transaction.get(categoryRef),
            transaction.get(categoriesRef.where('nameKey', '==', category.nameKey))
        ]);
        if (id && !existingSnapshot.exists) throw new HttpsError('not-found', 'This category no longer exists.');
        if (duplicateSnapshot.docs.some(document => document.id !== categoryRef.id)) {
            throw new HttpsError('already-exists', 'A category with this name already exists.');
        }
        transaction.set(categoryRef, {
            ...category,
            icon: FieldValue.delete(),
            order: existingSnapshot.exists && Number.isSafeInteger(existingSnapshot.data().order)
                ? existingSnapshot.data().order
                : Date.now(),
            updatedAt: FieldValue.serverTimestamp(),
            ...(!existingSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
        }, { merge: true });
    });
    return { category: { id: categoryRef.id, ...category } };
});

export const setCategoryStatus = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    const { id, active } = request.data || {};
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || typeof active !== 'boolean') {
        throw new HttpsError('invalid-argument', 'A valid category ID and status are required.');
    }
    const categoryRef = getFirestore().collection(categoryCollection).doc(id);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(categoryRef);
        if (!snapshot.exists) throw new HttpsError('not-found', 'This category no longer exists.');
        transaction.update(categoryRef, { active, updatedAt: FieldValue.serverTimestamp() });
    });
    await writeAdminAudit(getFirestore(), request, 'category_status_changed', id, { active });
    return { id, active };
});

export const deleteCategory = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'settings');
    const id = request.data?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
        throw new HttpsError('invalid-argument', 'A valid category ID is required.');
    }
    const categoryRef = getFirestore().collection(categoryCollection).doc(id);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(categoryRef);
        if (!snapshot.exists) throw new HttpsError('not-found', 'This category no longer exists.');
        transaction.delete(categoryRef);
    });
    await writeAdminAudit(getFirestore(), request, 'category_deleted', id, {});
    return { id, deleted: true };
});

function isNonAnonymousUser(request) {
    return Boolean(request.auth && request.auth.token.firebase?.sign_in_provider !== 'anonymous');
}

function normalizeLocationText(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLocaleLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function riderServiceAreaCoversOrder(serviceArea, order) {
    const normalizedArea = normalizeLocationText(serviceArea);
    if (!normalizedArea) return false;
    const orderAreas = [
        order.deliveryLocationLandmark,
        order.deliveryLocationTown,
        order.deliveryLocationDistrict,
        order.deliveryLocationRegion,
        order.deliveryAddress
    ].map(normalizeLocationText).filter(Boolean);
    return orderAreas.some(area =>
        normalizedArea === area ||
        normalizedArea.includes(area) ||
        area.includes(normalizedArea)
    );
}

async function requireStaffAccount(request, role) {
    if (!isNonAnonymousUser(request)) {
        throw new HttpsError('unauthenticated', 'A staff sign-in is required.');
    }
    if (request.auth.token.role !== role) {
        throw new HttpsError('permission-denied', `Only ${role} accounts can perform this action.`);
    }

    const snapshot = await getFirestore().collection('staffDirectory').doc(request.auth.uid).get();
    const staff = snapshot.data();
    if (!snapshot.exists || staff?.role !== role || staff.status !== 'active') {
        throw new HttpsError('permission-denied', 'This staff account is not active.');
    }
    return staff;
}

async function resolveMerchantStaffBusinessId(request, merchantStaff) {
    if (typeof merchantStaff.merchantId === 'string' && merchantStaff.merchantId) {
        return merchantStaff.merchantId;
    }
    const privateSnapshot = await getFirestore()
        .collection('merchantPrivate')
        .where('ownerUid', '==', request.auth.uid)
        .limit(2)
        .get();
    if (privateSnapshot.size !== 1) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to one business.');
    }
    return privateSnapshot.docs[0].id;
}

async function requireAdminPermission(request, permission) {
    const staff = await requireStaffAccount(request, 'admin');
    const permissions = Array.isArray(staff.permissions) ? staff.permissions : adminPermissionNames;
    if (!permissions.includes(permission)) {
        throw new HttpsError('permission-denied', `This administrator does not have ${permission} permission.`);
    }
    return staff;
}

async function writeAdminAudit(db, request, action, target, details = {}) {
    await db.collection('adminAuditLog').add({
        action,
        target,
        actorUid: request.auth.uid,
        actorRole: request.auth.token.role || 'admin',
        details,
        createdAt: FieldValue.serverTimestamp()
    });
}

function appendOrderStatusHistory(order, status, actorUid, actorRole, reason) {
    const history = Array.isArray(order.statusHistory) ? order.statusHistory.slice(-49) : [];
    return [...history, {
        status,
        at: new Date().toISOString(),
        actorUid,
        actorRole,
        ...(reason ? { reason } : {})
    }];
}

function wasAdminAcceptedOrder(order) {
    if (order?.adminAcceptedAt || order?.adminAcceptedByUid) return true;
    return Array.isArray(order?.statusHistory) && order.statusHistory.some(entry =>
        entry?.status === 'preparing' &&
        entry?.actorRole === 'admin'
    );
}

function appendOrderActionLog(transaction, orderRef, {
    action,
    actorUid,
    actorRole,
    actorName,
    fromStatus,
    toStatus,
    reason,
    cashAmount,
    logId
}) {
    const actionLogRef = logId
        ? orderRef.collection('actionLogs').doc(logId)
        : orderRef.collection('actionLogs').doc();
    transaction.create(actionLogRef, {
        action,
        performedByRole: actorRole,
        actorUid,
        actorName: String(actorName || 'Staff').slice(0, 100),
        fromStatus,
        toStatus,
        ...(reason ? { reason } : {}),
        ...(Number.isSafeInteger(cashAmount) ? { cashAmount, currency: 'UGX' } : {}),
        timestamp: FieldValue.serverTimestamp()
    });
    return actionLogRef.id;
}

function timestampToIso(value) {
    return value?.toDate?.().toISOString() || null;
}

function validateOrderId(orderId) {
    if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(orderId)) {
        throw new HttpsError('invalid-argument', 'A valid order ID is required.');
    }
    return orderId;
}

async function sendOperationalNotification(uid, notificationType, title, body, orderId) {
    if (typeof uid !== 'string' || !uid) return;
    try {
        const db = getFirestore();
        const preferenceSnapshot = await db.collection('notificationPreferences').doc(uid).get();
        const preferences = preferenceSnapshot.data() || {};
        const categoryMap = {
            'customer-order-status': 'customerOrders',
            'customer-delivery-status': 'customerOrders',
            'customer-rider-assigned': 'customerOrders',
            'merchant-new-order': 'merchantOrders',
            'merchant-order': 'merchantOrders',
            'merchant-order-update': 'merchantOrders',
            'rider-verification': 'riderVerification',
            'rider-offer': 'riderOffers',
            'rider-delivery-offer': 'riderOffers',
            'rider-delivery-status': 'riderOffers',
            'rider-incident': 'adminIncidents',
            'rider-sos': 'adminIncidents',
            'admin-order-queue': 'adminVerification',
            'staff-payout-request': 'adminPayouts',
            'admin-payout': 'adminPayouts',
            'admin-verification': 'adminVerification'
        };
        const category = categoryMap[notificationType];
        if (category && preferences.categories?.[category] === false) return;
        const quietHours = preferences.quietHours || {};
        const urgentTypes = new Set(['rider-sos', 'rider-incident', 'admin-sos']);
        if (quietHours.enabled === true && !urgentTypes.has(notificationType)) {
            const kampala = getKampalaDateTime();
            const [hour, minute] = kampala.time.split(':').map(Number);
            const currentMinutes = hour * 60 + minute;
            const start = quietHours.start?.split(':').map(Number) || [];
            const end = quietHours.end?.split(':').map(Number) || [];
            if (start.length === 2 && end.length === 2) {
                const startMinutes = start[0] * 60 + start[1];
                const endMinutes = end[0] * 60 + end[1];
                const quiet = startMinutes <= endMinutes
                    ? currentMinutes >= startMinutes && currentMinutes < endMinutes
                    : currentMinutes >= startMinutes || currentMinutes < endMinutes;
                if (quiet) return;
            }
        }
        const devices = await db.collection('pushSubscriptions')
            .where('uid', '==', uid)
            .limit(50)
            .get();
        const tokenDocuments = devices.docs.filter(document =>
            typeof document.data().token === 'string' && document.data().token
        );
        const subscriptionRole = tokenDocuments[0]?.data().role || 'user';
        const notificationRole = notificationType === 'rider-offer' || notificationType === 'rider-delivery-offer' || notificationType === 'rider-verification'
            ? 'rider'
            : notificationType === 'rider-incident' || notificationType === 'rider-sos' ||
                notificationType === 'admin-order-queue' || notificationType === 'staff-payout-request' ||
                notificationType === 'admin-payout' || notificationType === 'admin-verification'
                ? 'admin'
                : notificationType === 'merchant-new-order' || notificationType === 'merchant-order' || notificationType === 'merchant-order-update'
                    ? 'merchant'
                    : subscriptionRole === 'merchant' || subscriptionRole === 'rider' || subscriptionRole === 'admin'
                        ? subscriptionRole
                        : 'user';
        const notificationUrl = `/#${notificationRole}${orderId ? `?order=${encodeURIComponent(orderId)}` : ''}`;
        for (let offset = 0; offset < tokenDocuments.length; offset += 500) {
            const batch = tokenDocuments.slice(offset, offset + 500);
            const tokens = batch.map(document => document.data().token);
            const result = await getMessaging().sendEachForMulticast({
                tokens,
                notification: { title, body },
                data: {
                    url: notificationUrl,
                    orderId,
                    notificationType
                },
                webpush: {
                    notification: {
                        icon: `${appUrl}/assets/ingofood-pwa-512.png`,
                        badge: `${appUrl}/assets/food-delivery-rider-badge-96.png`,
                        tag: `${notificationType}-${orderId}`,
                        requireInteraction: true,
                        vibrate: [200, 100, 200]
                    },
                    fcmOptions: { link: `${appUrl}${notificationUrl}` }
                }
            });
            const invalidCodes = new Set([
                'messaging/registration-token-not-registered',
                'messaging/invalid-registration-token'
            ]);
            const cleanup = [];
            result.responses.forEach((response, index) => {
                if (response.success) return;
                if (invalidCodes.has(response.error?.code)) {
                    cleanup.push(batch[index].ref.delete());
                    cleanup.push(getMessaging().unsubscribeFromTopic(batch[index].data().token, allTopics));
                } else {
                    logger.warn('Failed to send an operational push notification.', {
                        uid,
                        orderId,
                        notificationType,
                        errorCode: response.error?.code || 'unknown'
                    });
                }
            });
            await Promise.all(cleanup);
            await db.collection('notificationLogs').doc().set({
                uid,
                notificationType,
                orderId,
                tokenCount: tokens.length,
                successCount: result.successCount,
                failureCount: result.failureCount,
                invalidTokenCount: cleanup.length ? cleanup.length / 2 : 0,
                sentAt: FieldValue.serverTimestamp()
            });
        }
    } catch (error) {
        logger.error('Unable to deliver an operational push notification.', {
            uid,
            orderId,
            notificationType,
            error
        });
    }
}

async function sendAdminQueueNotifications(title, body, orderId) {
    try {
        const administrators = await getFirestore().collection('staffDirectory')
            .where('role', '==', 'admin')
            .where('status', '==', 'active')
            .limit(50)
            .get();
        await Promise.all(administrators.docs.map(administrator =>
            sendOperationalNotification(administrator.id, 'admin-order-queue', title, body, orderId)
        ));
    } catch (error) {
        logger.error('Unable to send admin queue notifications.', { orderId, error });
    }
}

const appVersionPattern = /<meta\s+name=["']application-version["']\s+content=["']([^"']+)["']/i;

async function getLiveAppVersion() {
    const response = await fetch(`${appUrl}/index.html`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Unable to check the live app version: HTTP ${response.status}.`);

    const html = await response.text();
    const version = html.match(appVersionPattern)?.[1];
    if (!version) throw new Error('The live app does not declare an application-version.');
    return version;
}

async function sendAppUpdateIfVersionChanged(messaging) {
    const version = await getLiveAppVersion();
    const versionFile = getStorage().bucket().file('notification-automation/last-app-version.txt');
    const [exists] = await versionFile.exists();

    if (!exists) {
        await versionFile.save(version, { resumable: false });
        return;
    }

    const [storedVersion] = await versionFile.download();
    if (storedVersion.toString('utf8') === version) return;

    await messaging.send({
        topic: appUpdateTopic,
        notification: {
            title: 'Ingofood has been updated',
            body: `Version ${version} is now available. Open Ingofood to get the latest experience.`
        },
        data: { url: '/' },
        webpush: {
            notification: {
                icon: `${appUrl}/assets/ingofood-pwa-512.png`,
                badge: `${appUrl}/assets/food-delivery-rider-badge-96.png`,
                requireInteraction: true,
                vibrate: [200, 100, 200]
            },
            fcmOptions: { link: `${appUrl}/` }
        }
    });
    await versionFile.save(version, { resumable: false });
}

function validateSubscription(request) {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required to register this device.');

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Subscription details are required.');
    }
    if (typeof data.token !== 'string' || data.token.length < 20 || data.token.length > 4096) {
        throw new HttpsError('invalid-argument', 'A valid push token is required.');
    }
    if (!roles.includes(data.role)) throw new HttpsError('invalid-argument', 'An app role is required.');
    if (data.role !== (request.auth.token.role || 'user')) {
        throw new HttpsError('permission-denied', 'Notification role must match the signed-in account.');
    }
    if (typeof data.appUpdates !== 'boolean' || typeof data.marketing !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Notification preferences are invalid.');
    }
    if (data.categories !== undefined && (!data.categories || typeof data.categories !== 'object' ||
        Array.isArray(data.categories))) {
        throw new HttpsError('invalid-argument', 'Notification categories are invalid.');
    }
    if (data.quietHours !== undefined && (!data.quietHours || typeof data.quietHours !== 'object' ||
        Array.isArray(data.quietHours))) {
        throw new HttpsError('invalid-argument', 'Quiet hours are invalid.');
    }
    return data;
}

export const registerPushSubscription = onCall({ region, maxInstances: 3 }, async request => {
    const data = validateSubscription(request);
    const messaging = getMessaging();
    const subscriptions = [
        ...roles.map(role => data.role === role
            ? messaging.subscribeToTopic(data.token, `ingofood_role_${role}`)
            : messaging.unsubscribeFromTopic(data.token, `ingofood_role_${role}`)),
        data.appUpdates
            ? messaging.subscribeToTopic(data.token, appUpdateTopic)
            : messaging.unsubscribeFromTopic(data.token, appUpdateTopic),
        data.marketing
            ? messaging.subscribeToTopic(data.token, marketingTopic)
            : messaging.unsubscribeFromTopic(data.token, marketingTopic)
    ];
    await Promise.all(subscriptions);
    await getFirestore().collection('pushSubscriptions')
        .doc(createHash('sha256').update(data.token).digest('hex'))
        .set({
            uid: request.auth.uid,
            token: data.token,
            role: data.role,
            appUpdates: data.appUpdates,
            marketing: data.marketing,
            categories: data.categories || {},
            quietHours: data.quietHours || {},
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });

    return { registered: true };
});

export const getNotificationPreferences = onCall({ region, maxInstances: 5 }, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.');
    const snapshot = await getFirestore().collection('notificationPreferences')
        .doc(request.auth.uid).get();
    return {
        preferences: snapshot.exists ? snapshot.data() : {
            categories: {},
            quietHours: { enabled: false, start: '22:00', end: '07:00' }
        }
    };
});

export const saveNotificationPreferences = onCall({ region, maxInstances: 5 }, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.');
    const data = request.data || {};
    const categories = data.categories;
    const quietHours = data.quietHours;
    if (!categories || typeof categories !== 'object' || Array.isArray(categories) ||
        !quietHours || typeof quietHours !== 'object' || Array.isArray(quietHours) ||
        typeof quietHours.enabled !== 'boolean' ||
        typeof quietHours.start !== 'string' || typeof quietHours.end !== 'string' ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(quietHours.start) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(quietHours.end)) {
        throw new HttpsError('invalid-argument', 'Choose valid notification categories and quiet hours.');
    }
    const normalizedCategories = Object.fromEntries(Object.entries(categories)
        .filter(([key, value]) => typeof key === 'string' && typeof value === 'boolean')
        .slice(0, 30));
    await getFirestore().collection('notificationPreferences').doc(request.auth.uid).set({
        uid: request.auth.uid,
        role: request.auth.token.role || 'user',
        categories: normalizedCategories,
        quietHours,
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return { saved: true };
});

export const testPushNotification = onCall({ region, maxInstances: 5 }, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required.');
    const devices = await getFirestore().collection('pushSubscriptions')
        .where('uid', '==', request.auth.uid)
        .limit(50)
        .get();
    const tokens = devices.docs.map(document => document.data().token)
        .filter(token => typeof token === 'string' && token.length > 20);
    if (!tokens.length) {
        throw new HttpsError('failed-precondition', 'Enable notifications on this device first.');
    }
    const result = await getMessaging().sendEachForMulticast({
        tokens,
        notification: {
            title: 'Ingofood notification test',
            body: 'Push notifications are working for this account.'
        },
        data: {
            url: '/#home',
            notificationType: 'notification-test',
            orderId: ''
        },
        webpush: {
            notification: {
                icon: `${appUrl}/assets/ingofood-pwa-512.png`,
                badge: `${appUrl}/assets/food-delivery-rider-badge-96.png`,
                tag: 'notification-test',
                requireInteraction: false,
                vibrate: [100, 70, 100]
            },
            fcmOptions: { link: `${appUrl}/#home` }
        }
    });
    await getFirestore().collection('notificationLogs').doc().set({
        uid: request.auth.uid,
        role: request.auth.token.role || 'user',
        notificationType: 'notification-test',
        tokenCount: tokens.length,
        successCount: result.successCount,
        failureCount: result.failureCount,
        sentAt: FieldValue.serverTimestamp()
    });
    return { successCount: result.successCount, failureCount: result.failureCount };
});

export const unregisterPushSubscription = onCall({ region, maxInstances: 3 }, async request => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign-in is required to remove this device.');
    const token = request.data?.token;
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096) {
        throw new HttpsError('invalid-argument', 'A valid push token is required.');
    }

    const messaging = getMessaging();
    await Promise.all(allTopics.map(topic => messaging.unsubscribeFromTopic(token, topic)));
    await getFirestore().collection('pushSubscriptions')
        .doc(createHash('sha256').update(token).digest('hex'))
        .delete();
    return { unregistered: true };
});

export const saveCustomerProfile = onCall({ region, maxInstances: 5 }, async request => {
    if (!isNonAnonymousUser(request)) throw new HttpsError('unauthenticated', 'A customer account is required to save a profile.');
    if ((request.auth.token.role || 'user') !== 'user') {
        throw new HttpsError('permission-denied', 'Only customer accounts can save a customer profile.');
    }

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Customer profile details are required.');
    }
    if ((data.displayName !== undefined && typeof data.displayName !== 'string') ||
        (data.phoneNumber !== undefined && typeof data.phoneNumber !== 'string') ||
        (data.photoPath !== undefined &&
            (typeof data.photoPath !== 'string' ||
                data.photoPath !== `customer-profile-photos/${request.auth.uid}/avatar`))) {
        throw new HttpsError('invalid-argument', 'Profile name, phone, or photo path is invalid.');
    }

    const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    const phoneNumber = typeof data.phoneNumber === 'string' ? data.phoneNumber.trim() : '';
    if (displayName.length > 100) throw new HttpsError('invalid-argument', 'Name must be 100 characters or fewer.');
    if (phoneNumber && (!/^[+0-9()\s-]{8,24}$/.test(phoneNumber) || phoneNumber.replace(/\D/g, '').length < 8)) {
        throw new HttpsError('invalid-argument', 'Enter a valid contact phone number.');
    }

    const profileRef = getFirestore().collection('customerProfiles').doc(request.auth.uid);
    const currentProfile = await profileRef.get();
    const currentData = currentProfile.data() || {};
    const phoneChanged = phoneNumber && phoneNumber !== currentData.phoneNumber;
    await profileRef.set({
        uid: request.auth.uid,
        email: request.auth.token.email || '',
        displayName,
        ...(phoneNumber ? { phoneNumber } : {}),
        ...(data.photoPath ? { photoPath: data.photoPath } : {}),
        phoneReviewStatus: phoneChanged
            ? 'pending'
            : currentData.phoneReviewStatus || 'not_provided',
        ...(currentProfile.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    return { saved: true, phoneReviewStatus: phoneChanged ? 'pending' : currentData.phoneReviewStatus || 'not_provided' };
});

export const getCustomerProfile = onCall({ region, maxInstances: 5 }, async request => {
    if (!isNonAnonymousUser(request)) {
        throw new HttpsError('unauthenticated', 'A customer account is required to load a profile.');
    }
    if ((request.auth.token.role || 'user') !== 'user') {
        throw new HttpsError('permission-denied', 'Only customer accounts can load a customer profile.');
    }

    const snapshot = await getFirestore().collection('customerProfiles').doc(request.auth.uid).get();
    const profile = snapshot.data() || {};
    return {
        displayName: typeof profile.displayName === 'string'
            ? profile.displayName
            : String(request.auth.token.name || ''),
        phoneNumber: typeof profile.phoneNumber === 'string' ? profile.phoneNumber : '',
        photoPath: typeof profile.photoPath === 'string' ? profile.photoPath : ''
    };
});

export const saveAdminCustomerRecord = onCall({ region, maxInstances: 5 }, async request => {
    const administrator = await requireAdminPermission(request, 'users');
    const data = request.data || {};
    const requestId = data.requestId;
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    const address = typeof data.address === 'string' ? data.address.trim() : '';
    const walletCredit = data.walletCredit === undefined || data.walletCredit === '' ? 0 : Number(data.walletCredit);
    const phoneE164 = normalizePhoneNumber(phone);
    if (typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        !name || name.length > 100 || !phoneE164 ||
        (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) ||
        !address || address.length > 300 ||
        !Number.isSafeInteger(walletCredit) || walletCredit < 0 || walletCredit > 100000000) {
        throw new HttpsError('invalid-argument', 'Enter a valid customer name, Uganda phone, optional email, address, and whole UGX credit.');
    }
    const db = getFirestore();
    const phoneHash = createHash('sha256').update(phoneE164).digest('hex');
    const customerRef = db.collection('adminCustomerDirectory').doc(phoneHash);
    const creditRef = db.collection('customerWalletLedger').doc(`${phoneHash}_${requestId}`);
    const payloadHash = createHash('sha256').update(JSON.stringify({
        name, phoneE164, email, address, walletCredit
    })).digest('hex');
    const result = await db.runTransaction(async transaction => {
        const [customerSnapshot, creditSnapshot] = await Promise.all([
            transaction.get(customerRef),
            transaction.get(creditRef)
        ]);
        if (customerSnapshot.exists) {
            const current = customerSnapshot.data();
            if (current.createdByRequestHash === payloadHash) {
                return { id: customerRef.id, repeated: true };
            }
            throw new HttpsError('already-exists', 'A customer with this phone number is already registered.');
        }
        transaction.create(customerRef, {
            name,
            phone: phoneE164,
            email,
            address,
            walletCreditRecorded: walletCredit,
            walletCreditSpendable: false,
            walletCreditNote: walletCredit ? 'Wallet checkout is not enabled; credit is recorded but not spendable.' : '',
            status: 'active',
            createdByUid: request.auth.uid,
            createdByName: administrator.displayName || '',
            createdByRequestHash: payloadHash,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        if (walletCredit > 0 && !creditSnapshot.exists) {
            transaction.create(creditRef, {
                customerId: customerRef.id,
                phone: phoneE164,
                amount: walletCredit,
                currency: 'UGX',
                type: 'admin_initial_credit',
                status: 'recorded_not_spendable',
                createdByUid: request.auth.uid,
                createdAt: FieldValue.serverTimestamp()
            });
        }
        return { id: customerRef.id, repeated: false };
    });
    return result;
});

export const listAdminCustomerRecords = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'users');
    const snapshot = await getFirestore().collection('adminCustomerDirectory')
        .orderBy('createdAt', 'desc')
        .limit(500)
        .get();
    return {
        customers: snapshot.docs.map(document => {
            const { createdByRequestHash, ...customer } = document.data();
            return {
                id: document.id,
                ...customer,
                createdAt: timestampToIso(customer.createdAt),
                updatedAt: timestampToIso(customer.updatedAt)
            };
        })
    };
});

export const createStaffAccount = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'users');

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Staff account details are required.');
    }
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    const phoneNumber = typeof data.phoneNumber === 'string' ? data.phoneNumber.trim() : '';
    const staffRole = data.role;
    const merchantId = typeof data.merchantId === 'string' ? data.merchantId.trim() : '';
    const vehicle = typeof data.vehicle === 'string' ? data.vehicle.trim() : '';
    const numberPlate = typeof data.numberPlate === 'string' ? data.numberPlate.trim() : '';
    const serviceArea = typeof data.serviceArea === 'string' ? data.serviceArea.trim() : '';
    const permissions = Array.isArray(data.permissions)
        ? [...new Set(data.permissions.filter(permission => adminPermissionNames.includes(permission)))]
        : adminPermissionNames;
    const cashFloatLimit = data.cashFloatLimit === undefined ? 0 : Number(data.cashFloatLimit);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        throw new HttpsError('invalid-argument', 'Enter a valid staff email address.');
    }
    if (!displayName || displayName.length > 100) {
        throw new HttpsError('invalid-argument', 'Staff name is required and must be 100 characters or fewer.');
    }
    if (!['merchant', 'rider', 'admin'].includes(staffRole)) {
        throw new HttpsError('invalid-argument', 'Choose merchant, rider, or admin for the staff role.');
    }
    if (staffRole !== 'admin' && data.permissions !== undefined) {
        throw new HttpsError('invalid-argument', 'Admin permissions can only be assigned to admin accounts.');
    }
    if ((staffRole === 'merchant' && !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId)) ||
        (staffRole !== 'merchant' && merchantId)) {
        throw new HttpsError('invalid-argument', 'Merchant accounts must be linked to one existing business record.');
    }
    if (phoneNumber && (!/^[+0-9()\s-]{8,24}$/.test(phoneNumber) ||
        phoneNumber.replace(/\D/g, '').length < 8)) {
        throw new HttpsError('invalid-argument', 'Enter a valid staff contact number.');
    }
    if (staffRole === 'rider' &&
        ((vehicle && !['Motorcycle', 'Car', 'Bicycle'].includes(vehicle)) ||
            numberPlate.length > 30 || serviceArea.length > 160 ||
            !Number.isSafeInteger(cashFloatLimit) || cashFloatLimit < 0 || cashFloatLimit > 100000000 ||
            (data.riderOnboarding === true && (!vehicle || !serviceArea || !phoneNumber)))) {
        throw new HttpsError('invalid-argument', 'Rider onboarding requires a valid vehicle, phone, service area, and whole UGX cash-float limit.');
    }

    const auth = getAuth();
    let user;
    let created = false;
    let claimsUpdated = false;
    let originalClaims = {};
    try {
        try {
            user = await auth.getUserByEmail(email);
            originalClaims = user.customClaims || {};
        } catch (error) {
            if (error.code !== 'auth/user-not-found') throw error;
            user = await auth.createUser({
                email,
                displayName,
                password: randomBytes(48).toString('base64url')
            });
            created = true;
        }

        const existingRole = originalClaims.role;
        if (existingRole && existingRole !== 'user' && existingRole !== staffRole) {
            throw new HttpsError('already-exists', 'This account already has a different staff role.');
        }
        await auth.setCustomUserClaims(user.uid, { ...originalClaims, role: staffRole });
        claimsUpdated = true;
        const db = getFirestore();
        await db.runTransaction(async transaction => {
            let merchantPrivateRef;
            let riderProfileSnapshot;
            if (staffRole === 'merchant') {
                const merchantRef = db.collection('merchants').doc(merchantId);
                merchantPrivateRef = db.collection('merchantPrivate').doc(merchantId);
                const [merchantSnapshot, privateSnapshot] = await Promise.all([
                    transaction.get(merchantRef),
                    transaction.get(merchantPrivateRef)
                ]);
                const merchant = merchantSnapshot.data();
                const currentOwnerUid = privateSnapshot.data()?.ownerUid;
                if (!merchantSnapshot.exists || !['pending', 'active'].includes(merchant.status) ||
                    merchant.sampleData === true) {
                    throw new HttpsError('failed-precondition', 'Assign merchant accounts only to a real, non-sample business record.');
                }
                if (currentOwnerUid && currentOwnerUid !== user.uid) {
                    throw new HttpsError('already-exists', 'That business already has a merchant account owner.');
                }
            }
            if (staffRole === 'rider') {
                riderProfileSnapshot = await transaction.get(db.collection('riderProfiles').doc(user.uid));
            }

            transaction.set(db.collection('staffDirectory').doc(user.uid), {
                uid: user.uid,
                email,
                displayName,
                ...(phoneNumber ? { phoneNumber } : {}),
                ...(merchantId ? { merchantId } : {}),
                ...(staffRole === 'rider' && vehicle ? { vehicle } : {}),
                ...(staffRole === 'rider' && serviceArea ? { serviceArea } : {}),
                role: staffRole,
                ...(staffRole === 'admin' ? { permissions } : {}),
                status: 'active',
                updatedAt: FieldValue.serverTimestamp(),
                ...(!originalClaims.role ? { createdAt: FieldValue.serverTimestamp() } : {})
            }, { merge: true });
            if (staffRole === 'rider') {
                transaction.set(db.collection('riderProfiles').doc(user.uid), {
                    uid: user.uid,
                    availability: 'offline',
                    ...(vehicle ? { vehicle } : {}),
                    ...(numberPlate ? { numberPlate } : {}),
                    ...(serviceArea ? { serviceArea } : {}),
                    cashFloatLimit,
                    verificationStatus: riderProfileSnapshot?.data()?.verificationStatus || 'pending',
                    dispatchEligible: riderProfileSnapshot?.data()?.dispatchEligible === true,
                    updatedAt: FieldValue.serverTimestamp(),
                    ...(!originalClaims.role ? { createdAt: FieldValue.serverTimestamp() } : {})
                }, { merge: true });
            }
            if (merchantPrivateRef) {
                transaction.set(merchantPrivateRef, {
                    ownerUid: user.uid,
                    updatedAt: FieldValue.serverTimestamp()
                }, { merge: true });
            }
        });
    } catch (error) {
        try {
            if (created && user) await auth.deleteUser(user.uid);
            else if (claimsUpdated && user) await auth.setCustomUserClaims(user.uid, originalClaims);
        } catch (cleanupError) {
            logger.error('Failed to roll back a partial staff account creation.', {
                uid: user?.uid || '',
                error: cleanupError
            });
        }
        throw error;
    }

    logger.info('Created or assigned staff account.', {
        uid: user.uid,
        role: staffRole,
        created,
        administratorUid: request.auth.uid
    });
    await writeAdminAudit(getFirestore(), request, 'staff_account_created', email, {
        role: staffRole,
        uid: user.uid,
        permissions: staffRole === 'admin' ? permissions : []
    });
    return { uid: user.uid, email, role: staffRole, created, ...(merchantId ? { merchantId } : {}) };
});

export const listStaffAccounts = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'users');
    const snapshot = await getFirestore().collection('staffDirectory')
        .where('role', 'in', ['merchant', 'rider', 'admin'])
        .limit(500)
        .get();
    return {
        accounts: snapshot.docs.map(document => {
            const account = document.data();
            return {
                uid: document.id,
                email: String(account.email || ''),
                displayName: String(account.displayName || ''),
                phoneNumber: String(account.phoneNumber || ''),
                role: String(account.role || ''),
                permissions: Array.isArray(account.permissions) ? account.permissions : adminPermissionNames,
                status: String(account.status || ''),
                merchantId: String(account.merchantId || ''),
                vehicle: String(account.vehicle || ''),
                serviceArea: String(account.serviceArea || ''),
                createdAt: timestampToIso(account.createdAt),
                updatedAt: timestampToIso(account.updatedAt)
            };
        }).sort((left, right) => left.displayName.localeCompare(right.displayName, 'en'))
    };
});

export const registerRider = onCall({ region, maxInstances: 5 }, async request => {
    if (!isNonAnonymousUser(request)) {
        throw new HttpsError('unauthenticated', 'A signed-in account is required.');
    }
    const currentRole = request.auth.token.role;
    if (currentRole === 'rider') {
        await requireStaffAccount(request, 'rider');
    } else if (currentRole && currentRole !== 'user') {
        throw new HttpsError('permission-denied', 'Only customer or rider accounts can register a rider profile.');
    }

    const data = request.data || {};
    const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    const phoneNumber = typeof data.phoneNumber === 'string' ? data.phoneNumber.trim() : '';
    const vehicle = typeof data.vehicle === 'string' ? data.vehicle.trim() : '';
    const numberPlate = typeof data.numberPlate === 'string' ? data.numberPlate.trim() : '';
    const serviceArea = typeof data.serviceArea === 'string' ? data.serviceArea.trim() : '';
    if (!displayName || displayName.length > 100 ||
        !/^[+0-9()\s-]{8,24}$/.test(phoneNumber) ||
        phoneNumber.replace(/\D/g, '').length < 8 ||
        !['Motorcycle', 'Car', 'Bicycle'].includes(vehicle) ||
        numberPlate.length > 30 || serviceArea.length > 160 ||
        !serviceArea) {
        throw new HttpsError('invalid-argument', 'Enter a valid rider name, phone, vehicle, number plate, and service area.');
    }

    const auth = getAuth();
    const user = await auth.getUser(request.auth.uid);
    const originalClaims = user.customClaims || {};
    if (currentRole !== 'rider') {
        await auth.setCustomUserClaims(request.auth.uid, { ...originalClaims, role: 'rider' });
    }
    const db = getFirestore();
    try {
        await db.runTransaction(async transaction => {
            const staffRef = db.collection('staffDirectory').doc(request.auth.uid);
            const profileRef = db.collection('riderProfiles').doc(request.auth.uid);
            const profileSnapshot = await transaction.get(profileRef);
            const existing = profileSnapshot.data() || {};
            transaction.set(staffRef, {
                uid: request.auth.uid,
                email: user.email || '',
                displayName,
                phoneNumber,
                role: 'rider',
                status: 'active',
                vehicle,
                serviceArea,
                updatedAt: FieldValue.serverTimestamp(),
                ...(!originalClaims.role ? { createdAt: FieldValue.serverTimestamp() } : {})
            }, { merge: true });
            transaction.set(profileRef, {
                uid: request.auth.uid,
                vehicle,
                numberPlate,
                serviceArea,
                availability: 'offline',
                verificationStatus: existing.verificationStatus || 'pending',
                dispatchEligible: existing.dispatchEligible === true,
                platformStatus: existing.platformStatus || 'pendingVerification',
                updatedAt: FieldValue.serverTimestamp(),
                ...(!profileSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
            }, { merge: true });
        });
    } catch (error) {
        if (currentRole !== 'rider') {
            await auth.setCustomUserClaims(request.auth.uid, originalClaims);
        }
        throw error;
    }
    return { uid: request.auth.uid, verificationStatus: 'pending', platformStatus: 'pendingVerification' };
});

export const setRiderPlatformStatus = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'riders');
    const riderUid = request.data?.riderUid;
    const status = request.data?.status;
    if (typeof riderUid !== 'string' || riderUid.length < 1 || riderUid.length > 128 ||
        !['active', 'suspended'].includes(status)) {
        throw new HttpsError('invalid-argument', 'Choose a rider and a valid platform status.');
    }
    const db = getFirestore();
    const staffRef = db.collection('staffDirectory').doc(riderUid);
    const profileRef = db.collection('riderProfiles').doc(riderUid);
    await db.runTransaction(async transaction => {
        const [staffSnapshot, profileSnapshot] = await Promise.all([
            transaction.get(staffRef),
            transaction.get(profileRef)
        ]);
        if (!staffSnapshot.exists || staffSnapshot.data().role !== 'rider' || !profileSnapshot.exists) {
            throw new HttpsError('not-found', 'The rider account could not be found.');
        }
        const profile = profileSnapshot.data();
        if (status === 'active' &&
            (profile.verificationStatus !== 'verified' || profile.dispatchEligible !== true)) {
            throw new HttpsError('failed-precondition', 'The rider must be verified before activation.');
        }
        transaction.update(profileRef, {
            platformStatus: status,
            ...(status === 'suspended' ? { availability: 'offline' } : {}),
            updatedAt: FieldValue.serverTimestamp()
        });
    });
    return { riderUid, status };
});

export const listEligibleRiders = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    const address = typeof request.data?.address === 'string' ? request.data.address.trim().toLocaleLowerCase() : '';
    const db = getFirestore();
    const profileSnapshot = await db.collection('riderProfiles').limit(500).get();
    const riders = await Promise.all(profileSnapshot.docs.map(async document => {
        const profile = document.data();
        if (profile.verificationStatus !== 'verified' || profile.dispatchEligible !== true ||
            profile.availability !== 'online' ||
            (profile.platformStatus && profile.platformStatus !== 'active')) return null;
        const staffSnapshot = await db.collection('staffDirectory').doc(document.id).get();
        const riderStaff = staffSnapshot.data();
        if (!staffSnapshot.exists || riderStaff.role !== 'rider' || riderStaff.status !== 'active') return null;
        const serviceArea = String(profile.serviceArea || riderStaff.serviceArea || '').trim();
        if (address && serviceArea && !address.includes(serviceArea.toLocaleLowerCase()) &&
            !serviceArea.toLocaleLowerCase().includes(address)) return null;
        return {
            uid: document.id,
            name: riderStaff.displayName || '',
            phoneNumber: riderStaff.phoneNumber || '',
            email: riderStaff.email || '',
            vehicle: profile.vehicle || riderStaff.vehicle || '',
            numberPlate: profile.numberPlate || '',
            serviceArea,
            availability: profile.availability,
            verificationStatus: profile.verificationStatus,
            dispatchEligible: profile.dispatchEligible
        };
    }));
    return { merchantId: staff.merchantId, riders: riders.filter(Boolean) };
});

export const requestMerchantRiderPartnership = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    const riderUid = request.data?.riderUid;
    if (typeof riderUid !== 'string' || riderUid.length < 1 || riderUid.length > 128) {
        throw new HttpsError('invalid-argument', 'Choose a valid rider.');
    }
    const db = getFirestore();
    const [staffSnapshot, profileSnapshot] = await Promise.all([
        db.collection('staffDirectory').doc(riderUid).get(),
        db.collection('riderProfiles').doc(riderUid).get()
    ]);
    const riderStaff = staffSnapshot.data();
    const profile = profileSnapshot.data();
    if (!staffSnapshot.exists || riderStaff.role !== 'rider' || riderStaff.status !== 'active' ||
        !profileSnapshot.exists || profile.verificationStatus !== 'verified' ||
        profile.dispatchEligible !== true ||
        (profile.platformStatus && profile.platformStatus !== 'active')) {
        throw new HttpsError('failed-precondition', 'This rider is not approved for partnerships.');
    }
    const relationshipRef = db.collection('merchantRiderRelationships')
        .doc(`${staff.merchantId}_${riderUid}`);
    await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(relationshipRef);
        const existing = snapshot.data();
        if (existing?.status === 'approved') return;
        transaction.set(relationshipRef, {
            merchantId: staff.merchantId,
            riderUid,
            status: 'requested',
            requestedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
    });
    return { merchantId: staff.merchantId, riderUid, status: 'requested' };
});

export const acceptMerchantRiderPartnership = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'rider');
    const merchantId = request.data?.merchantId;
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId)) {
        throw new HttpsError('invalid-argument', 'Choose a valid merchant.');
    }
    const relationshipRef = getFirestore().collection('merchantRiderRelationships')
        .doc(`${merchantId}_${request.auth.uid}`);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(relationshipRef);
        if (!snapshot.exists || snapshot.data().status !== 'requested') {
            throw new HttpsError('failed-precondition', 'This partnership request is no longer pending.');
        }
        transaction.update(relationshipRef, {
            status: 'riderAccepted',
            riderAcceptedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        await writeAdminAudit(getFirestore(), request, 'manual_payment_confirmed', orderId, {
            decision,
            reference
        });
    });
    return { merchantId, riderUid: request.auth.uid, status: 'riderAccepted' };
});

export const approveMerchantRiderPartnership = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const merchantId = request.data?.merchantId;
    const riderUid = request.data?.riderUid;
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        typeof riderUid !== 'string' || riderUid.length < 1 || riderUid.length > 128) {
        throw new HttpsError('invalid-argument', 'Choose a valid merchant and rider.');
    }
    const relationshipRef = getFirestore().collection('merchantRiderRelationships')
        .doc(`${merchantId}_${riderUid}`);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(relationshipRef);
        if (!snapshot.exists || snapshot.data().status !== 'riderAccepted') {
            throw new HttpsError('failed-precondition', 'The rider must accept before platform approval.');
        }
        transaction.update(relationshipRef, {
            status: 'approved',
            approvedByUid: request.auth.uid,
            approvedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        await writeAdminAudit(getFirestore(), request, 'rider_review_changed', riderUid, {
            decision,
            dispatchEligible: request.data?.dispatchEligible === true
        });
    });
    return { merchantId, riderUid, status: 'approved' };
});

export const listMerchantRiderRelationships = onCall({ region, maxInstances: 5 }, async request => {
    const role = request.auth?.token?.role;
    if (!['merchant', 'rider', 'admin'].includes(role)) {
        throw new HttpsError('permission-denied', 'A merchant, rider, or admin account is required.');
    }
    const staff = await requireStaffAccount(request, role);
    const db = getFirestore();
    let query = db.collection('merchantRiderRelationships');
    if (role === 'merchant') query = query.where('merchantId', '==', staff.merchantId);
    if (role === 'rider') query = query.where('riderUid', '==', request.auth.uid);
    query = query.limit(500);
    const snapshot = await query.get();
    return {
        relationships: snapshot.docs.map(document => ({ id: document.id, ...document.data() }))
    };
});

export const bootstrapFirstAdmin = onCall({ region, maxInstances: 2 }, async request => {
    if (!isNonAnonymousUser(request) ||
        String(request.auth.token.email || '').toLowerCase() !== initialAdminEmail ||
        request.auth.token.email_verified !== true) {
        throw new HttpsError('permission-denied', 'The first administrator must sign in with the verified bootstrap email.');
    }

    const auth = getAuth();
    const user = await auth.getUser(request.auth.uid);
    const existingRole = user.customClaims?.role;
    if (existingRole && existingRole !== 'user' && existingRole !== 'admin') {
        throw new HttpsError('permission-denied', 'This account already has a different staff role.');
    }

    const db = getFirestore();
    const bootstrapRef = db.collection('platformConfig').doc('firstAdminBootstrap');
    await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(bootstrapRef);
        const current = snapshot.data();
        if (current && current.uid !== user.uid) {
            throw new HttpsError('already-exists', 'The first administrator has already been assigned.');
        }
        if (!snapshot.exists) {
            transaction.create(bootstrapRef, {
                uid: user.uid,
                email: initialAdminEmail,
                status: 'provisioning',
                createdAt: FieldValue.serverTimestamp()
            });
        }
    });

    await auth.setCustomUserClaims(user.uid, { ...user.customClaims, role: 'admin' });
    await db.collection('staffDirectory').doc(user.uid).set({
        uid: user.uid,
        email: initialAdminEmail,
        displayName: user.displayName || 'Platform Administrator',
        role: 'admin',
        status: 'active',
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    await bootstrapRef.set({
        uid: user.uid,
        email: initialAdminEmail,
        status: 'complete',
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    logger.info('Bootstrapped the first administrator.', { uid: user.uid });
    return { role: 'admin', bootstrapped: true };
});

export const listCustomerCatalog = onCall({ region, maxInstances: 5 }, async () => {
    const db = getFirestore();
    const currentKampalaTime = getKampalaDateTime();
    const merchantsSnapshot = await db.collection('merchants')
        .where('status', '==', 'active')
        .where('orderingEnabled', '==', true)
        .where('sampleData', '==', false)
        .limit(50)
        .get();
    const vendors = await Promise.all(merchantsSnapshot.docs
        .filter(document => isCustomerCatalogMerchant(document.data()))
        .map(async document => {
            const merchant = document.data();
            const [privateSnapshot, productsSnapshot, specialHoursSnapshot] = await Promise.all([
                db.collection('merchantPrivate').doc(document.id).get(),
                document.ref.collection('menuItems').where('active', '==', true).limit(100).get(),
                document.ref.collection('specialHours').doc(currentKampalaTime.date).get()
            ]);
            const effectiveOpen = isMerchantOpenNow(true, specialHoursSnapshot.data());
            return {
                id: document.id,
                name: String(merchant.name || ''),
                category: String(merchant.category || ''),
                address: String(merchant.address || ''),
                region: String(merchant.region || ''),
                district: String(merchant.district || ''),
                town: String(merchant.town || ''),
                landmark: String(merchant.landmark || ''),
                coordinates: merchant.coordinates || null,
                profilePhotoUrl: String(merchant.profilePhotoUrl || ''),
                coverPhotoUrl: String(merchant.coverPhotoUrl || ''),
                sampleData: merchant.sampleData === true,
                orderingEnabled: merchant.status === 'active' &&
                    merchant.orderingEnabled === true &&
                    merchant.sampleData !== true &&
                    Boolean(privateSnapshot.data()?.ownerUid),
                orderingOpen: merchant.status === 'active' &&
                    merchant.orderingEnabled === true &&
                    merchant.orderingOpen === true &&
                    merchant.sampleData !== true &&
                    Boolean(privateSnapshot.data()?.ownerUid) &&
                    effectiveOpen,
                deliveryFee: Number.isSafeInteger(merchant.deliveryFee) ? merchant.deliveryFee : null,
                minimumOrder: Number.isSafeInteger(merchant.minimumOrder) ? merchant.minimumOrder : null,
                products: productsSnapshot.docs
                    .filter(productDocument => productDocument.data().sampleData !== true &&
                        productDocument.data().inStock === true)
                    .map(productDocument => ({
                        id: productDocument.id,
                        name: String(productDocument.data().name || ''),
                        category: String(productDocument.data().category || 'Menu'),
                        categoryId: String(productDocument.data().categoryId || '').toLocaleLowerCase(),
                        description: String(productDocument.data().description || ''),
                        price: Number.isSafeInteger(productDocument.data().price) ? productDocument.data().price : 0,
                        image: String(productDocument.data().image || ''),
                        inStock: true,
                        addons: Array.isArray(productDocument.data().addons)
                            ? productDocument.data().addons.filter(addon =>
                                addon && typeof addon.id === 'string' &&
                                /^[a-z0-9_-]{1,80}$/.test(addon.id) &&
                                typeof addon.name === 'string' && addon.name.trim() &&
                                Number.isSafeInteger(addon.price) && addon.price >= 0
                            ).map(addon => ({
                                id: addon.id,
                                name: addon.name,
                                price: addon.price
                            }))
                            : []
                    })).filter(product => product.name && product.price > 0)
            };
        }));
    return { vendors: vendors.filter(vendor => vendor.products.length > 0) };
});

export const listAdminMerchantCatalog = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const snapshot = await getFirestore().collection('merchants').limit(100).get();
    const merchants = await Promise.all(snapshot.docs
        .filter(document => document.data().sampleData !== true)
        .map(async document => {
            const merchant = document.data();
            const [privateSnapshot, menuSnapshot] = await Promise.all([
                getFirestore().collection('merchantPrivate').doc(document.id).get(),
                document.ref.collection('menuItems').where('active', '==', true).limit(100).get()
            ]);
            return {
                id: document.id,
                name: String(merchant.name || ''),
                category: String(merchant.category || ''),
                address: String(merchant.address || ''),
                town: String(merchant.town || ''),
                profilePhotoUrl: String(merchant.profilePhotoUrl || ''),
                coverPhotoUrl: String(merchant.coverPhotoUrl || ''),
                status: String(merchant.status || 'pending'),
                orderingEnabled: merchant.orderingEnabled === true,
                orderingOpen: merchant.orderingOpen === true,
                ownerLinked: Boolean(privateSnapshot.data()?.ownerUid),
                deliveryFeeConfigured: Number.isSafeInteger(merchant.deliveryFee),
                minimumOrderConfigured: Number.isSafeInteger(merchant.minimumOrder),
                activeMenuItems: menuSnapshot.docs.filter(menuItem =>
                    menuItem.data().sampleData !== true
                ).length
            };
        }));
    return { merchants };
});

export const saveMerchantCatalog = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Business details are required.');
    }
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
    const category = data.category;
    const address = typeof data.address === 'string' ? data.address.trim() : '';
    const landmark = typeof data.landmark === 'string' ? data.landmark.trim() : '';
    const regionId = typeof data.regionId === 'string' ? data.regionId.trim() : '';
    const districtId = typeof data.districtId === 'string' ? data.districtId.trim() : '';
    const townId = typeof data.townId === 'string' ? data.townId.trim() : '';
    const landmarkId = typeof data.landmarkId === 'string' ? data.landmarkId.trim() : '';
    const managementMode = data.managementMode === undefined ? 'self_serve' : data.managementMode;
    const commissionPercent = data.commissionPercent === undefined ? 0 : data.commissionPercent;
    const payoutMethod = data.payoutMethod === undefined ? '' : data.payoutMethod;
    const payoutPhone = typeof data.payoutPhone === 'string' ? data.payoutPhone.trim() : '';
    const payoutAccountName = typeof data.payoutAccountName === 'string' ? data.payoutAccountName.trim() : '';
    const bankName = typeof data.bankName === 'string' ? data.bankName.trim() : '';
    const bankAccount = typeof data.bankAccount === 'string' ? data.bankAccount.trim() : '';
    const merchantId = typeof data.merchantId === 'string' ? data.merchantId.trim() : '';
    const deliveryFee = data.deliveryFee;
    const minimumOrder = data.minimumOrder;
    const products = data.products;
    const initialMenuTemplateId = typeof data.initialMenuTemplateId === 'string'
        ? data.initialMenuTemplateId.trim()
        : '';
    const initialMenuStorePrice = data.initialMenuStorePrice;
    const profilePhotoDataUrl = typeof data.profilePhotoDataUrl === 'string' ? data.profilePhotoDataUrl : '';
    const coverPhotoDataUrl = typeof data.coverPhotoDataUrl === 'string' ? data.coverPhotoDataUrl : '';
    if (!name || name.length > 120 || !['Restaurant', 'Grocery', 'Retail', 'Pharmacy', 'Bar'].includes(category) ||
        address.length < 8 || address.length > 300 || !landmark || landmark.length > 120 ||
        !['self_serve', 'admin_managed'].includes(managementMode) ||
        phone.length > 32 ||
        (merchantId && !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId))) {
        throw new HttpsError('invalid-argument', 'Business name, category, address, landmark, management mode, or business ID is invalid.');
    }
    if (!Number.isSafeInteger(deliveryFee) || deliveryFee < 0 || deliveryFee > 1000000 ||
        !Number.isSafeInteger(minimumOrder) || minimumOrder < 0 || minimumOrder > 10000000 ||
        !Number.isSafeInteger(commissionPercent) || commissionPercent < 0 || commissionPercent > 100) {
        throw new HttpsError('invalid-argument', 'Delivery fee and minimum order must be valid UGX whole amounts.');
    }
    if (payoutMethod && !['momo', 'bank'].includes(payoutMethod)) {
        throw new HttpsError('invalid-argument', 'Choose a valid payout method.');
    }
    if (payoutPhone.length > 24 || payoutAccountName.length > 100 || bankName.length > 100 || bankAccount.length > 80) {
        throw new HttpsError('invalid-argument', 'Payout details are too long.');
    }
    if (payoutMethod === 'momo' && (!payoutPhone || !payoutAccountName) ||
        payoutMethod === 'bank' && (!bankName || !bankAccount || !payoutAccountName)) {
        throw new HttpsError('invalid-argument', 'Complete the selected payout method details.');
    }
    const locationIds = [regionId, districtId, townId, landmarkId];
    if (!locationIds.every(id => /^[A-Za-z0-9_-]{1,120}$/.test(id))) {
        throw new HttpsError('invalid-argument', 'Choose a complete Uganda region, district, town, and landmark.');
    }
    if (!Array.isArray(products) || products.length > 100) {
        throw new HttpsError('invalid-argument', 'A maximum of 100 initial catalogue items is allowed.');
    }

    let resolvedProducts = Array.isArray(products) ? products : [];
    if (initialMenuTemplateId) {
        if (!/^[A-Za-z0-9_-]{1,120}$/.test(initialMenuTemplateId)) {
            throw new HttpsError('invalid-argument', 'Choose a valid global menu item.');
        }
        if (!Number.isSafeInteger(initialMenuStorePrice) || initialMenuStorePrice < 1 || initialMenuStorePrice > 100000000) {
            throw new HttpsError('invalid-argument', 'Enter a valid whole UGX store price for the selected menu item.');
        }
        const templateSnapshot = await getFirestore().collection('globalMenuItems').doc(initialMenuTemplateId).get();
        if (!templateSnapshot.exists || templateSnapshot.data().active !== true) {
            throw new HttpsError('failed-precondition', 'The selected global menu item is unavailable.');
        }
        const template = templateSnapshot.data();
        resolvedProducts = [{
            name: template.name,
            category: template.category,
            description: template.description || '',
            price: initialMenuStorePrice,
            image: template.image || '',
            emoji: template.emoji || '',
            addons: Array.isArray(template.addons) ? template.addons : []
        }];
    }

    const normalizedProducts = resolvedProducts.map((product, index) => {
        if (!product || typeof product !== 'object' ||
            typeof product.name !== 'string' || !product.name.trim() || product.name.trim().length > 160 ||
            typeof product.category !== 'string' || !product.category.trim() || product.category.trim().length > 80 ||
            (product.description !== undefined && typeof product.description !== 'string') ||
            !Number.isSafeInteger(product.price) || product.price < 1 || product.price > 100000000) {
            throw new HttpsError('invalid-argument', `Catalogue item ${index + 1} has invalid details or price.`);
        }
        const slug = product.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
        const rawAddons = product.addons === undefined ? [] : product.addons;
        if (!Array.isArray(rawAddons) || rawAddons.length > 10) {
            throw new HttpsError('invalid-argument', `Catalogue item ${index + 1} has invalid add-ons.`);
        }
        const addons = rawAddons.map(addon => {
            if (!addon || typeof addon !== 'object' ||
                typeof addon.name !== 'string' || !addon.name.trim() || addon.name.trim().length > 80 ||
                !Number.isSafeInteger(addon.price) || addon.price < 0 || addon.price > 1000000) {
                throw new HttpsError('invalid-argument', `Catalogue item ${index + 1} has an invalid add-on.`);
            }
            const addonSlug = addon.name.trim().toLowerCase()
                .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
            return {
                id: addonSlug || `option-${index + 1}`,
                name: addon.name.trim(),
                price: addon.price
            };
        });
        if (new Set(addons.map(addon => addon.id)).size !== addons.length) {
            throw new HttpsError('invalid-argument', `Catalogue item ${index + 1} add-on names must be unique.`);
        }
        return {
            id: `item-${slug || 'product'}-${index + 1}`,
            name: product.name.trim(),
            category: product.category.trim(),
            categoryId: product.category.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
            description: (product.description || '').trim().slice(0, 500),
            image: typeof product.image === 'string' ? product.image.trim().slice(0, 2000) : '',
            img: typeof product.emoji === 'string' ? product.emoji.trim().slice(0, 8) : '',
            price: product.price,
            addons,
            inStock: true,
            approvalStatus: 'approved'
        };
    });
    if (new Set(normalizedProducts.map(product => product.id)).size !== normalizedProducts.length) {
        throw new HttpsError('invalid-argument', 'Catalogue item names must be unique.');
    }

    const db = getFirestore();
    const locationSnapshots = await Promise.all(locationIds.map(id =>
        db.collection(deliveryLocationCollection).doc(id).get()
    ));
    const [regionSnapshot, districtSnapshot, townSnapshot, landmarkSnapshot] = locationSnapshots;
    const regionNode = regionSnapshot.data();
    const districtNode = districtSnapshot.data();
    const townNode = townSnapshot.data();
    const landmarkNode = landmarkSnapshot.data();
    if (!regionSnapshot.exists || regionNode.type !== 'region' || regionNode.active !== true ||
        !districtSnapshot.exists || districtNode.type !== 'district' || districtNode.active !== true ||
        districtNode.parentId !== regionSnapshot.id ||
        !townSnapshot.exists || !['town', 'city'].includes(townNode.type) || townNode.active !== true ||
        townNode.parentId !== districtSnapshot.id ||
        !landmarkSnapshot.exists || landmarkNode.type !== 'landmark' || landmarkNode.active !== true ||
        landmarkNode.parentId !== townSnapshot.id) {
        throw new HttpsError('failed-precondition', 'Choose a valid active Uganda location hierarchy.');
    }
    const locationNames = {
        region: regionNode.name,
        district: districtNode.name,
        town: townNode.name
    };
    const merchantRef = merchantId
        ? db.collection('merchants').doc(merchantId)
        : db.collection('merchants').doc();
    const existingSnapshot = await merchantRef.get();
    if (existingSnapshot.data()?.sampleData === true) {
        throw new HttpsError('failed-precondition', 'Create a new business record instead of converting a sample listing.');
    }
    const profileImage = await uploadMerchantBrandImage(merchantRef.id, 'profile', profilePhotoDataUrl);
    const coverImage = profilePhotoDataUrl && coverPhotoDataUrl === profilePhotoDataUrl
        ? profileImage
        : await uploadMerchantBrandImage(merchantRef.id, 'cover', coverPhotoDataUrl);
    const existingProducts = await merchantRef.collection('menuItems').get();
    const status = existingSnapshot.data()?.status === 'active' ? 'active' : 'pending';
    const nextProductIds = new Set(normalizedProducts.map(product => product.id));
    const batch = db.batch();
    existingProducts.docs.forEach(document => {
        if (!nextProductIds.has(document.id)) batch.update(document.ref, { active: false, updatedAt: FieldValue.serverTimestamp() });
    });
    normalizedProducts.forEach(product => {
        batch.set(merchantRef.collection('menuItems').doc(product.id), {
            ...product,
            active: true,
            updatedAt: FieldValue.serverTimestamp(),
            ...(!existingSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
        }, { merge: true });
    });
    batch.set(merchantRef, {
        name,
        ...(phone ? { phone } : {}),
        category,
        address,
        region: locationNames.region,
        district: locationNames.district,
        town: locationNames.town,
        landmark,
        managementMode,
        commissionPercent,
        currency: 'UGX',
        deliveryFee,
        minimumOrder,
        status,
        orderingEnabled: existingSnapshot.data()?.orderingEnabled === true,
        orderingOpen: existingSnapshot.data()?.orderingOpen === true,
        sampleData: false,
        ...(profileImage ? {
            profilePhotoPath: profileImage.path,
            profilePhotoUrl: profileImage.url
        } : {}),
        ...(coverImage ? {
            coverPhotoPath: coverImage.path,
            coverPhotoUrl: coverImage.url
        } : {}),
        updatedAt: FieldValue.serverTimestamp(),
        ...(!existingSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
    }, { merge: true });
    if (payoutMethod) {
        batch.set(db.collection('merchantPrivate').doc(merchantRef.id), {
            payoutDetails: payoutMethod === 'momo'
                ? { method: 'momo', phone: payoutPhone, accountName: payoutAccountName }
                : { method: 'bank', bankName, accountNumber: bankAccount, accountName: payoutAccountName },
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
    }
    await batch.commit();
    return { merchantId: merchantRef.id, status, orderingEnabled: false };
});

export const listMerchantMenu = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const snapshot = await getFirestore().collection('merchants').doc(staff.merchantId)
        .collection('menuItems').limit(500).get();
    return {
        items: snapshot.docs.filter(document => document.data().deleted !== true).map(document => ({
            id: document.id,
            ...document.data(),
            source: 'firestore',
            updatedAt: timestampToIso(document.data().updatedAt),
            createdAt: timestampToIso(document.data().createdAt)
        }))
    };
});

export const saveMerchantMenuCategory = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    const name = typeof request.data?.name === 'string' ? request.data.name.trim() : '';
    if (!name || name.length > 80) {
        throw new HttpsError('invalid-argument', 'Enter a menu category name of 80 characters or fewer.');
    }
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const merchantRef = getFirestore().collection('merchants').doc(staff.merchantId);
    const merchantSnapshot = await merchantRef.get();
    if (!merchantSnapshot.exists || merchantSnapshot.data().sampleData === true) {
        throw new HttpsError('not-found', 'This production business is not available.');
    }
    await merchantRef.update({
        menuCategories: FieldValue.arrayUnion(name),
        updatedAt: FieldValue.serverTimestamp()
    });
    await writeAdminAudit(getFirestore(), request, 'merchant_approval_changed', merchantId, {
        decision,
        status: decision === 'approve' ? 'active' : 'pending',
        reason: typeof request.data?.reason === 'string' ? request.data.reason : ''
    });
    return { name };
});

export const listAdminMerchantMenu = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const snapshot = await getFirestore().collectionGroup('menuItems').limit(500).get();
    const records = snapshot.docs.map(document => ({
        ...document.data(),
        id: document.id,
        merchantId: document.ref.parent.parent.id,
        source: 'firestore'
    })).filter(item => item.deleted !== true);
    const merchantIds = [...new Set(records.map(item => item.merchantId))];
    const [merchantSnapshots, privateSnapshots] = await Promise.all([
        Promise.all(merchantIds.map(id => getFirestore().collection('merchants').doc(id).get())),
        Promise.all(merchantIds.map(id => getFirestore().collection('merchantPrivate').doc(id).get()))
    ]);
    const merchantNames = new Map();
    merchantIds.forEach((merchantId, index) => {
        const merchant = merchantSnapshots[index];
        const privateRecord = privateSnapshots[index];
        if (merchant.exists &&
            merchant.data().sampleData !== true &&
            privateRecord.exists &&
            typeof privateRecord.data()?.ownerUid === 'string') {
            merchantNames.set(merchantId, String(merchant.data().name || 'Business'));
        }
    });
    return {
        items: records.filter(item => merchantNames.has(item.merchantId)).map(item => ({
            ...item,
            vendorName: merchantNames.get(item.merchantId) || 'Business',
            updatedAt: timestampToIso(item.updatedAt),
            createdAt: timestampToIso(item.createdAt)
        }))
    };
});

export const listAdminGlobalMenuItems = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const db = getFirestore();
    await ensureDefaultGlobalMenuItemsSeeded(db);
    const snapshot = await db.collection('globalMenuItems').orderBy('name').limit(500).get();
    return {
        items: snapshot.docs.map(document => ({
            id: document.id,
            ...document.data(),
            createdAt: timestampToIso(document.data().createdAt),
            updatedAt: timestampToIso(document.data().updatedAt)
        }))
    };
});

export const saveAdminGlobalMenuItem = onCall({ region, maxInstances: 10 }, async request => {
    const administrator = await requireAdminPermission(request, 'merchants');
    const data = request.data || {};
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const category = typeof data.category === 'string' ? data.category.trim() : '';
    const description = typeof data.description === 'string' ? data.description.trim() : '';
    const image = typeof data.image === 'string' ? data.image.trim() : '';
    const photoDataUrl = typeof data.photoDataUrl === 'string' ? data.photoDataUrl : '';
    const emoji = typeof data.emoji === 'string' ? data.emoji.trim().slice(0, 8) : '';
    const suggestedPrice = data.suggestedPrice;
    const active = data.active !== false;
    const rawAddons = Array.isArray(data.addons) ? data.addons : [];
    if (!name || name.length > 160 || !category || category.length > 80 ||
        description.length > 500 ||
        (!Number.isSafeInteger(suggestedPrice) || suggestedPrice < 0 || suggestedPrice > 100000000) ||
        (image && !/^https?:\/\//i.test(image)) ||
        rawAddons.length > 10) {
        throw new HttpsError('invalid-argument', 'Enter valid global menu item details and category.');
    }
    const addons = rawAddons.map((addon, index) => {
        if (!addon || typeof addon !== 'object' ||
            typeof addon.name !== 'string' || !addon.name.trim() || addon.name.trim().length > 80 ||
            !Number.isSafeInteger(addon.price) || addon.price < 0 || addon.price > 1000000 ||
            (addon.required !== undefined && typeof addon.required !== 'boolean')) {
            throw new HttpsError('invalid-argument', `Modifier ${index + 1} is invalid.`);
        }
        return {
            id: addon.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60),
            name: addon.name.trim(),
            price: addon.price,
            required: addon.required === true
        };
    });
    const db = getFirestore();
    const collection = db.collection('globalMenuItems');
    const ref = id && /^[A-Za-z0-9_-]{1,120}$/.test(id) ? collection.doc(id) : collection.doc();
    const uploadedImage = await uploadGlobalMenuImage(ref.id, photoDataUrl);
    const finalImage = uploadedImage || image;
    await ref.set({
        name,
        nameKey: name.normalize('NFKC').toLocaleLowerCase(),
        category,
        categoryId: category.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        description,
        image: finalImage,
        emoji,
        suggestedPrice,
        addons,
        active,
        updatedByUid: request.auth.uid,
        updatedByName: administrator.displayName || '',
        updatedAt: FieldValue.serverTimestamp(),
        ...(!id ? { createdAt: FieldValue.serverTimestamp() } : {})
    }, { merge: true });
    return { id: ref.id, name, category, active };
});

export const setAdminGlobalMenuItemStatus = onCall({ region, maxInstances: 10 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const id = request.data?.id;
    const active = request.data?.active;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id) || typeof active !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Choose a valid menu item and status.');
    }
    const ref = getFirestore().collection('globalMenuItems').doc(id);
    const snapshot = await ref.get();
    if (!snapshot.exists) throw new HttpsError('not-found', 'This global menu item no longer exists.');
    await ref.update({ active, updatedAt: FieldValue.serverTimestamp() });
    return { id, active };
});

export const deleteAdminGlobalMenuItem = onCall({ region, maxInstances: 10 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const id = request.data?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
        throw new HttpsError('invalid-argument', 'A valid global menu item ID is required.');
    }
    await getFirestore().collection('globalMenuItems').doc(id).delete();
    return { id, deleted: true };
});

export const listMerchantGlobalMenuCatalog = onCall({ region, maxInstances: 10 }, async request => {
    await requireStaffAccount(request, 'merchant');
    const db = getFirestore();
    await ensureDefaultGlobalMenuItemsSeeded(db);
    const snapshot = await db.collection('globalMenuItems')
        .where('active', '==', true)
        .limit(500)
        .get();
    return {
        items: snapshot.docs
            .map(document => ({ id: document.id, ...document.data() }))
            .sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'en'))
    };
});

export const addMerchantMenuFromGlobalItem = onCall({ region, maxInstances: 10 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const data = request.data || {};
    const templateId = data.templateId;
    const price = data.price;
    const rawAddons = Array.isArray(data.addons) ? data.addons : [];
    if (typeof templateId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(templateId) ||
        !Number.isSafeInteger(price) || price < 1 || price > 100000000 ||
        rawAddons.length > 10) {
        throw new HttpsError('invalid-argument', 'Choose a global menu item and enter a valid store price.');
    }
    const db = getFirestore();
    const templateRef = db.collection('globalMenuItems').doc(templateId);
    const templateSnapshot = await templateRef.get();
    if (!templateSnapshot.exists || templateSnapshot.data().active !== true) {
        throw new HttpsError('not-found', 'This global menu item is unavailable.');
    }
    const template = templateSnapshot.data();
    const addons = rawAddons.map((addon, index) => {
        if (!addon || typeof addon !== 'object' ||
            typeof addon.name !== 'string' || !addon.name.trim() ||
            !Number.isSafeInteger(addon.price) || addon.price < 0 || addon.price > 1000000 ||
            (addon.required !== undefined && typeof addon.required !== 'boolean')) {
            throw new HttpsError('invalid-argument', `Modifier ${index + 1} is invalid.`);
        }
        return {
            id: addon.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60),
            name: addon.name.trim(),
            price: addon.price,
            required: addon.required === true
        };
    });
    const merchantRef = db.collection('merchants').doc(staff.merchantId);
    const privateRef = db.collection('merchantPrivate').doc(staff.merchantId);
    const [merchantSnapshot, privateSnapshot] = await Promise.all([merchantRef.get(), privateRef.get()]);
    if (!merchantSnapshot.exists || merchantSnapshot.data().sampleData === true ||
        privateSnapshot.data()?.ownerUid !== request.auth.uid) {
        throw new HttpsError('permission-denied', 'This merchant account is not authorized to edit this menu.');
    }
    const itemRef = merchantRef.collection('menuItems').doc();
    await itemRef.set({
        name: template.name,
        category: template.category,
        categoryId: template.categoryId || '',
        description: template.description || '',
        image: template.image || '',
        img: template.emoji || '',
        price,
        addons,
        templateId,
        active: true,
        inStock: true,
        approvalStatus: 'approved',
        sampleData: false,
        deleted: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    });
    return { id: itemRef.id, templateId, merchantId: staff.merchantId };
});

export const saveMerchantMenuItem = onCall({ region, maxInstances: 10 }, async request => {
    const isAdmin = request.auth?.token?.role === 'admin';
    const staff = await requireStaffAccount(request, isAdmin ? 'admin' : 'merchant');
    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Menu item details are required.');
    }
    const merchantId = isAdmin ? data.merchantId : staff.merchantId;
    const itemId = typeof data.itemId === 'string' ? data.itemId.trim() : '';
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const category = typeof data.category === 'string' ? data.category.trim() : '';
    const description = typeof data.description === 'string' ? data.description.trim() : '';
    const price = data.price;
    const requestedInStock = data.inStock;
    const requestedActive = data.active;
    const rawAddons = data.addons === undefined ? [] : data.addons;
    const imageUrl = typeof data.image === 'string' ? data.image.trim() : '';
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        (itemId && !/^[A-Za-z0-9_-]{1,120}$/.test(itemId)) ||
        !name || name.length > 160 || !category || category.length > 80 ||
        description.length > 500 || !Number.isSafeInteger(price) || price < 1 || price > 100000000 ||
        (requestedInStock !== undefined && typeof requestedInStock !== 'boolean') ||
        (requestedActive !== undefined && typeof requestedActive !== 'boolean') ||
        !Array.isArray(rawAddons) || rawAddons.length > 10 ||
        (imageUrl && (!/^https:\/\//i.test(imageUrl) || imageUrl.length > 2000))) {
        throw new HttpsError('invalid-argument', 'The menu item contains invalid fields or a non-whole UGX price.');
    }
    const addons = rawAddons.map((addon, index) => {
        if (!addon || typeof addon !== 'object' ||
            typeof addon.name !== 'string' || !addon.name.trim() || addon.name.trim().length > 80 ||
            !Number.isSafeInteger(addon.price) || addon.price < 0 || addon.price > 1000000) {
            throw new HttpsError('invalid-argument', `Add-on ${index + 1} must have a name and a whole UGX price.`);
        }
        const slug = addon.name.trim().toLowerCase()
            .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
        return { id: slug || `option-${index + 1}`, name: addon.name.trim(), price: addon.price };
    });
    if (new Set(addons.map(addon => addon.id)).size !== addons.length) {
        throw new HttpsError('invalid-argument', 'Add-on names must be unique.');
    }

    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const merchantPrivateRef = db.collection('merchantPrivate').doc(merchantId);
    const itemRef = itemId ? merchantRef.collection('menuItems').doc(itemId) : merchantRef.collection('menuItems').doc();
    const [merchantSnapshot, privateSnapshot, existingSnapshot] = await Promise.all([
        merchantRef.get(),
        merchantPrivateRef.get(),
        itemRef.get()
    ]);
    if (!merchantSnapshot.exists || merchantSnapshot.data().sampleData === true) {
        throw new HttpsError('not-found', 'This is not an editable production business.');
    }
    if (!isAdmin && privateSnapshot.data()?.ownerUid !== request.auth.uid) {
        throw new HttpsError('permission-denied', 'This menu belongs to another business.');
    }
    if (itemId && !existingSnapshot.exists) {
        throw new HttpsError('not-found', 'This menu item does not exist.');
    }
    const inStock = requestedInStock === undefined
        ? (existingSnapshot.exists ? existingSnapshot.data().inStock === true : true)
        : requestedInStock;
    const active = requestedActive === undefined
        ? (existingSnapshot.exists ? existingSnapshot.data().active === true : true)
        : requestedActive;

    const photoDataUrl = data.photoDataUrl === undefined ? '' : data.photoDataUrl;
    const uploadedImage = photoDataUrl
        ? await uploadMenuImage(merchantId, itemRef.id, photoDataUrl)
        : null;
    const image = uploadedImage?.url || imageUrl || String(existingSnapshot.data()?.image || '');
    const existingApproval = existingSnapshot.data()?.approvalStatus;
    const approvalStatus = isAdmin ? 'approved' :
        existingApproval === 'approved' ? 'approved' :
            existingApproval === 'rejected' ? 'pending_approval' : 'pending_approval';
    const item = {
        name,
        category,
        categoryId: category.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        description,
        price,
        addons,
        image,
        active: isAdmin ? active && inStock : approvalStatus === 'approved' && active && inStock,
        inStock,
        approvalStatus,
        sampleData: false,
        deleted: false,
        updatedAt: FieldValue.serverTimestamp(),
        ...(!existingSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
    };
    try {
        const actionRef = itemRef.collection('actionLogs').doc();
        await db.runTransaction(async transaction => {
            transaction.set(itemRef, item, { merge: true });
            transaction.create(actionRef, {
                action: existingSnapshot.exists ? 'menu_item_updated' : 'menu_item_created',
                performedByRole: isAdmin ? 'admin' : 'merchant',
                actorUid: request.auth.uid,
                actorName: String(staff.displayName || ''),
                approvalStatus,
                timestamp: FieldValue.serverTimestamp()
            });
        });
    } catch (error) {
        if (uploadedImage) {
            try {
                await getStorage().bucket().file(uploadedImage.path).delete();
            } catch (cleanupError) {
                logger.error('Failed to remove an orphaned menu photo.', {
                    merchantId,
                    itemId: itemRef.id,
                    error: cleanupError
                });
            }
        }
        throw error;
    }
    logger.info('Saved a production menu item.', {
        merchantId,
        itemId: itemRef.id,
        actorUid: request.auth.uid,
        actorRole: isAdmin ? 'admin' : 'merchant'
    });
    return {
        id: itemRef.id,
        merchantId,
        vendorName: String(merchantSnapshot.data().name || ''),
        name,
        category,
        description,
        price,
        addons,
        image,
        approvalStatus,
        active: item.active,
        inStock,
        source: 'firestore'
    };
});

export const setMerchantMenuItemAvailability = onCall({ region, maxInstances: 10 }, async request => {
    const isAdmin = request.auth?.token?.role === 'admin';
    const staff = await requireStaffAccount(request, isAdmin ? 'admin' : 'merchant');
    const merchantId = isAdmin ? request.data?.merchantId : staff.merchantId;
    const itemId = request.data?.itemId;
    const inStock = request.data?.inStock;
    if (typeof merchantId !== 'string' || typeof itemId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        !/^[A-Za-z0-9_-]{1,120}$/.test(itemId) || typeof inStock !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Choose a valid menu item and stock status.');
    }
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const itemRef = merchantRef.collection('menuItems').doc(itemId);
    const [merchantSnapshot, privateSnapshot, itemSnapshot] = await Promise.all([
        merchantRef.get(),
        db.collection('merchantPrivate').doc(merchantId).get(),
        itemRef.get()
    ]);
    if (!merchantSnapshot.exists || !itemSnapshot.exists || itemSnapshot.data().deleted === true) {
        throw new HttpsError('not-found', 'This menu item is not available.');
    }
    if (!isAdmin && privateSnapshot.data()?.ownerUid !== request.auth.uid) {
        throw new HttpsError('permission-denied', 'This menu belongs to another business.');
    }
    const approvalStatus = itemSnapshot.data().approvalStatus || 'pending_approval';
    await itemRef.update({
        inStock,
        active: inStock && approvalStatus === 'approved',
        updatedAt: FieldValue.serverTimestamp()
    });
    return { itemId, inStock, active: inStock && approvalStatus === 'approved' };
});

export const setMerchantMenuItemApproval = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const { merchantId, itemId, approvalStatus } = request.data || {};
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        typeof itemId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(itemId) ||
        !['approved', 'rejected'].includes(approvalStatus)) {
        throw new HttpsError('invalid-argument', 'Choose a valid menu item and approval decision.');
    }
    const itemRef = getFirestore().collection('merchants').doc(merchantId)
        .collection('menuItems').doc(itemId);
    const snapshot = await itemRef.get();
    if (!snapshot.exists || snapshot.data().deleted === true) {
        throw new HttpsError('not-found', 'This menu item does not exist.');
    }
    const inStock = snapshot.data().inStock === true;
    await itemRef.update({
        approvalStatus,
        active: approvalStatus === 'approved' && inStock,
        reviewedBy: request.auth.uid,
        reviewedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    });
    return { merchantId, itemId, approvalStatus, active: approvalStatus === 'approved' && inStock };
});

export const deleteMerchantMenuItem = onCall({ region, maxInstances: 10 }, async request => {
    const isAdmin = request.auth?.token?.role === 'admin';
    const staff = await requireStaffAccount(request, isAdmin ? 'admin' : 'merchant');
    const merchantId = isAdmin ? request.data?.merchantId : staff.merchantId;
    const itemId = request.data?.itemId;
    if (typeof merchantId !== 'string' || typeof itemId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        !/^[A-Za-z0-9_-]{1,120}$/.test(itemId)) {
        throw new HttpsError('invalid-argument', 'Choose a valid menu item.');
    }
    const db = getFirestore();
    const [merchantSnapshot, privateSnapshot] = await Promise.all([
        db.collection('merchants').doc(merchantId).get(),
        db.collection('merchantPrivate').doc(merchantId).get()
    ]);
    if (!merchantSnapshot.exists || merchantSnapshot.data().sampleData === true) {
        throw new HttpsError('not-found', 'This is not an editable production business.');
    }
    if (!isAdmin && privateSnapshot.data()?.ownerUid !== request.auth.uid) {
        throw new HttpsError('permission-denied', 'This menu belongs to another business.');
    }
    const itemRef = db.collection('merchants').doc(merchantId).collection('menuItems').doc(itemId);
    const snapshot = await itemRef.get();
    if (!snapshot.exists || snapshot.data().deleted === true) {
        throw new HttpsError('not-found', 'This menu item does not exist.');
    }
    await itemRef.update({
        active: false,
        inStock: false,
        deleted: true,
        updatedAt: FieldValue.serverTimestamp()
    });
    return { merchantId, itemId, deleted: true };
});

export const activateMerchantOrdering = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const merchantId = request.data?.merchantId;
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId)) {
        throw new HttpsError('invalid-argument', 'A valid business ID is required.');
    }
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const [merchantSnapshot, privateSnapshot, productsSnapshot] = await Promise.all([
        merchantRef.get(),
        db.collection('merchantPrivate').doc(merchantId).get(),
        merchantRef.collection('menuItems').where('active', '==', true).limit(1).get()
    ]);
    if (!merchantSnapshot.exists) throw new HttpsError('not-found', 'This business record does not exist.');
    const merchant = merchantSnapshot.data();
    const missingRequirements = [];
    if (merchant.sampleData === true) missingRequirements.push('real business record');
    if (!privateSnapshot.data()?.ownerUid) missingRequirements.push('assigned merchant account');
    if (productsSnapshot.empty) missingRequirements.push('active catalogue item');
    if (!Number.isSafeInteger(merchant.deliveryFee)) missingRequirements.push('delivery fee');
    if (!Number.isSafeInteger(merchant.minimumOrder)) missingRequirements.push('minimum order');
    if (missingRequirements.length) {
        throw new HttpsError(
            'failed-precondition',
            `Cannot activate store: missing ${missingRequirements.join(', ')}.`
        );
    }
    await merchantRef.update({
        status: 'active',
        orderingEnabled: true,
        orderingOpen: true,
        orderingEnabledAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    });
    logger.info('Activated ordering for a merchant.', { merchantId, administratorUid: request.auth.uid });
    return { merchantId, status: 'active', orderingEnabled: true };
});

export const setMerchantApprovalStatus = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'merchants');
    const merchantId = request.data?.merchantId;
    const decision = request.data?.decision;
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        !['approve', 'suspend'].includes(decision)) {
        throw new HttpsError('invalid-argument', 'Choose a valid business and approval action.');
    }
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const [merchantSnapshot, privateSnapshot, productsSnapshot] = await Promise.all([
        merchantRef.get(),
        db.collection('merchantPrivate').doc(merchantId).get(),
        merchantRef.collection('menuItems').where('active', '==', true).limit(1).get()
    ]);
    if (!merchantSnapshot.exists) throw new HttpsError('not-found', 'This business record does not exist.');
    if (decision === 'approve' &&
        (merchantSnapshot.data().sampleData === true ||
            !privateSnapshot.data()?.ownerUid ||
            productsSnapshot.empty ||
            !Number.isSafeInteger(merchantSnapshot.data().deliveryFee) ||
            !Number.isSafeInteger(merchantSnapshot.data().minimumOrder))) {
        const merchant = merchantSnapshot.data();
        const missing = [];
        if (merchant.sampleData === true) missing.push('real business record');
        if (!privateSnapshot.data()?.ownerUid) missing.push('assigned merchant account');
        if (productsSnapshot.empty) missing.push('active catalogue item');
        if (!Number.isSafeInteger(merchant.deliveryFee)) missing.push('delivery fee');
        if (!Number.isSafeInteger(merchant.minimumOrder)) missing.push('minimum order');
        throw new HttpsError('failed-precondition', `Cannot approve store: missing ${missing.join(', ')}.`);
    }
    await merchantRef.update({
        status: decision === 'approve' ? 'active' : 'suspended',
        orderingEnabled: decision === 'approve',
        orderingOpen: decision === 'approve',
        ...(decision === 'approve'
            ? { orderingEnabledAt: FieldValue.serverTimestamp() }
            : { suspendedAt: FieldValue.serverTimestamp(), suspendedByUid: request.auth.uid }),
        updatedAt: FieldValue.serverTimestamp()
    });
    return { merchantId, status: decision === 'approve' ? 'active' : 'suspended', decision };
});

export const getMerchantOperationalStatus = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const snapshot = await getFirestore().collection('merchants').doc(staff.merchantId).get();
    if (!snapshot.exists) throw new HttpsError('not-found', 'The linked business record no longer exists.');
    const merchant = snapshot.data();
    return {
        merchantId: staff.merchantId,
        name: String(merchant.name || ''),
        status: String(merchant.status || 'pending'),
        orderingEnabled: merchant.orderingEnabled === true && merchant.sampleData !== true,
        orderingOpen: merchant.orderingOpen === true && merchant.orderingEnabled === true &&
            merchant.status === 'active' && merchant.sampleData !== true
    };
});

export const saveMerchantBusinessProfile = onCall({ region, maxInstances: 10 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const data = request.data || {};
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const category = typeof data.category === 'string' ? data.category : '';
    const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
    const address = typeof data.address === 'string' ? data.address.trim() : '';
    const deliveryFee = data.deliveryFee;
    const minimumOrder = data.minimumOrder;
    const prepTimeMinutes = data.prepTimeMinutes;
    const serviceAreas = Array.isArray(data.serviceAreas) ? data.serviceAreas : [];
    const weeklyHours = data.weeklyHours && typeof data.weeklyHours === 'object' ? data.weeklyHours : {};
    const coordinates = data.coordinates && typeof data.coordinates === 'object' ? data.coordinates : null;
    const location = data.location && typeof data.location === 'object' ? data.location : null;
    if (!name || name.length > 120 || !['Restaurant', 'Grocery', 'Retail', 'Pharmacy', 'Bar'].includes(category) ||
        address.length < 8 || address.length > 300 ||
        (phone && !/^[+0-9()\s-]{8,24}$/.test(phone)) ||
        !Number.isSafeInteger(deliveryFee) || deliveryFee < 0 || deliveryFee > 1000000 ||
        !Number.isSafeInteger(minimumOrder) || minimumOrder < 0 || minimumOrder > 10000000 ||
        !Number.isSafeInteger(prepTimeMinutes) || prepTimeMinutes < 5 || prepTimeMinutes > 180 ||
        serviceAreas.length > 100 || serviceAreas.some(area => typeof area !== 'string')) {
        throw new HttpsError('invalid-argument', 'Enter valid business identity, delivery, and preparation details.');
    }
    if (coordinates && (!Number.isFinite(coordinates.latitude) || !Number.isFinite(coordinates.longitude) ||
        coordinates.latitude < -90 || coordinates.latitude > 90 ||
        coordinates.longitude < -180 || coordinates.longitude > 180)) {
        throw new HttpsError('invalid-argument', 'Choose a valid store map pin.');
    }
    if (!location ||
        typeof location.region !== 'string' || typeof location.district !== 'string' ||
        typeof location.town !== 'string' || typeof location.landmark !== 'string' ||
        !location.region || !location.district || !location.town || !location.landmark) {
        throw new HttpsError('invalid-argument', 'Choose the complete region, district, town/city, and landmark hierarchy.');
    }
    const locationSnapshot = await getFirestore().collection(deliveryLocationCollection).get();
    const locationNodes = locationSnapshot.docs.map(document => ({ id: document.id, ...document.data() }));
    const regionNode = locationNodes.find(node =>
        node.type === 'region' && node.active === true && node.name === location.region);
    const districtNode = regionNode && locationNodes.find(node =>
        node.type === 'district' && node.active === true && node.name === location.district &&
        node.parentId === regionNode.id);
    const townNode = districtNode && locationNodes.find(node =>
        ['town', 'city'].includes(node.type) && node.active === true && node.name === location.town &&
        node.parentId === districtNode.id);
    const landmarkNode = townNode && locationNodes.find(node =>
        node.type === 'landmark' && node.active === true && node.name === location.landmark &&
        node.parentId === townNode.id);
    if (!regionNode || !districtNode || !townNode || !landmarkNode) {
        throw new HttpsError('invalid-argument', 'The selected store location does not match the active Uganda location hierarchy.');
    }
    const slugLocationPart = value => String(value || '').normalize('NFKD')
        .toLocaleLowerCase()
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
    const validServiceAreaIds = new Set();
    locationNodes.filter(node => ['town', 'city'].includes(node.type) && node.active === true).forEach(townArea => {
        const districtArea = locationNodes.find(node => node.id === townArea.parentId);
        const regionArea = districtArea && locationNodes.find(node => node.id === districtArea.parentId);
        if (districtArea && regionArea) {
            validServiceAreaIds.add(`${slugLocationPart(regionArea.name)}:${slugLocationPart(districtArea.name)}:${slugLocationPart(townArea.name)}`);
        }
    });
    if (!serviceAreas.length || serviceAreas.some(area => !validServiceAreaIds.has(area))) {
        throw new HttpsError('invalid-argument', 'Choose valid towns/cities from the active delivery coverage directory.');
    }
    const normalizedHours = {};
    const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    for (const day of dayNames) {
        const hours = weeklyHours[day];
        if (!hours || typeof hours !== 'object') continue;
        const open = typeof hours.open === 'string' ? hours.open : '';
        const close = typeof hours.close === 'string' ? hours.close : '';
        if (hours.closed !== true &&
            (!/^([01]\d|2[0-3]):[0-5]\d$/.test(open) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(close) || open >= close)) {
            throw new HttpsError('invalid-argument', 'Weekly operating hours must contain valid open and close times.');
        }
        normalizedHours[day] = hours.closed === true
            ? { closed: true, open: '', close: '' }
            : { closed: false, open, close };
    }
    await getFirestore().collection('merchants').doc(staff.merchantId).set({
        name,
        category,
        phone,
        address,
        deliveryFee,
        minimumOrder,
        prepTimeMinutes,
        serviceAreas,
        weeklyHours: normalizedHours,
        ...(coordinates && Number.isFinite(coordinates.latitude) && Number.isFinite(coordinates.longitude)
            ? { coordinates: { latitude: coordinates.latitude, longitude: coordinates.longitude } }
            : {}),
        ...(location ? {
            region: typeof location.region === 'string' ? location.region : '',
            district: typeof location.district === 'string' ? location.district : '',
            town: typeof location.town === 'string' ? location.town : '',
            landmark: typeof location.landmark === 'string' ? location.landmark : ''
        } : {}),
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return { merchantId: staff.merchantId, status: 'saved' };
});

export const setMerchantOrderingAvailability = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    const isOpen = request.data?.isOpen;
    if (typeof isOpen !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Store availability must be true or false.');
    }

    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const merchantRef = getFirestore().collection('merchants').doc(staff.merchantId);
    const merchantSnapshot = await merchantRef.get();
    const merchant = merchantSnapshot.data();
    if (!merchantSnapshot.exists || merchant.status !== 'active' ||
        merchant.orderingEnabled !== true || merchant.sampleData === true) {
        throw new HttpsError('failed-precondition', 'This business is not approved to accept orders.');
    }
    await merchantRef.update({
        orderingOpen: isOpen,
        orderingAvailabilityUpdatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    });
    logger.info('Merchant changed ordering availability.', {
        merchantId: staff.merchantId,
        merchantUid: request.auth.uid,
        isOpen
    });
    return { merchantId: staff.merchantId, isOpen };
});

function validateOrderMerchant(merchant, merchantPrivate, specialHours) {
    if (merchant.status !== 'active' || merchant.orderingEnabled !== true ||
        !isMerchantOpenNow(merchant.orderingOpen, specialHours) || merchant.sampleData === true ||
        typeof merchantPrivate.ownerUid !== 'string' || !merchantPrivate.ownerUid) {
        throw new HttpsError('failed-precondition', 'This restaurant is not accepting orders.');
    }
    if (!Number.isSafeInteger(merchant.deliveryFee) || merchant.deliveryFee < 0 ||
        !Number.isSafeInteger(merchant.minimumOrder) || merchant.minimumOrder < 0) {
        throw new HttpsError('failed-precondition', 'This restaurant has not configured its delivery fee and minimum order.');
    }
}

function normalizeRequestedOrderItems(items) {
    try {
        return normalizeOrderItems(items);
    } catch (error) {
        throw new HttpsError('invalid-argument', error.message);
    }
}

async function priceOrderInTransaction(transaction, merchantRef, merchant, normalizedItems, tipAmount) {
    const productsById = new Map();
    for (const item of normalizedItems) {
        if (productsById.has(item.productId)) continue;
        const productSnapshot = await transaction.get(
            merchantRef.collection('menuItems').doc(item.productId)
        );
        if (productSnapshot.exists) productsById.set(item.productId, productSnapshot.data());
    }

    let lines;
    let totals;
    try {
        lines = priceOrderLines(normalizedItems, productsById);
        totals = calculateOrderTotals(lines, merchant.deliveryFee, tipAmount);
    } catch (error) {
        throw new HttpsError('failed-precondition', error.message);
    }
    if (tipAmount > totals.subtotal) {
        throw new HttpsError('invalid-argument', 'The tip cannot exceed the item subtotal.');
    }
    return {
        ...totals,
        lines,
        minimumOrder: merchant.minimumOrder,
        minimumOrderMet: totals.subtotal >= merchant.minimumOrder
    };
}

export const quoteCustomerOrder = onCall({ region, maxInstances: 10 }, async request => {
    const authError = getCustomerOrderAuthError(request.auth);
    if (authError === 'unauthenticated') {
        throw new HttpsError('unauthenticated', 'Sign in or continue as a guest to review an order.');
    }
    if (authError) throw new HttpsError('permission-denied', 'Only customer accounts can review customer orders.');

    const data = request.data;
    const merchantId = data?.merchantId;
    const tipAmount = data?.tipAmount === undefined ? 0 : data.tipAmount;
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId)) {
        throw new HttpsError('invalid-argument', 'Select a valid restaurant.');
    }
    if (!Number.isSafeInteger(tipAmount) || tipAmount < 0 || tipAmount > 100000) {
        throw new HttpsError('invalid-argument', 'The courier tip is invalid.');
    }
    const normalizedItems = normalizeRequestedOrderItems(data.items);
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    return db.runTransaction(async transaction => {
        const currentKampalaTime = getKampalaDateTime();
        const [merchantSnapshot, merchantPrivateSnapshot, specialHoursSnapshot] = await Promise.all([
            transaction.get(merchantRef),
            transaction.get(db.collection('merchantPrivate').doc(merchantId)),
            transaction.get(merchantRef.collection('specialHours').doc(currentKampalaTime.date))
        ]);
        if (!merchantSnapshot.exists || !merchantPrivateSnapshot.exists) {
            throw new HttpsError('not-found', 'This restaurant is not available.');
        }
        const merchant = merchantSnapshot.data();
        validateOrderMerchant(merchant, merchantPrivateSnapshot.data(), specialHoursSnapshot.data());
        return priceOrderInTransaction(transaction, merchantRef, merchant, normalizedItems, tipAmount);
    });
});

export const createCashOnDeliveryOrder = onCall({ region, maxInstances: 10 }, async request => {
    const authError = getCustomerOrderAuthError(request.auth);
    if (authError === 'unauthenticated') {
        throw new HttpsError('unauthenticated', 'Sign in or continue as a guest to place an order.');
    }
    if (authError) {
        throw new HttpsError('permission-denied', 'Only customer accounts can place customer orders.');
    }
    const isGuestOrder = request.auth.token.firebase?.sign_in_provider === 'anonymous';

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Order details are required.');
    }

    const { merchantId, requestId, items, deliveryAddress } = data;
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId)) {
        throw new HttpsError('invalid-argument', 'Select a valid restaurant.');
    }
    if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new HttpsError('invalid-argument', 'A valid order request ID is required.');
    }
    if (!deliveryAddress || typeof deliveryAddress !== 'object' ||
        typeof deliveryAddress.fullAddress !== 'string' ||
        deliveryAddress.fullAddress.trim().length < 8 ||
        deliveryAddress.fullAddress.trim().length > 500) {
        throw new HttpsError('invalid-argument', 'Enter a complete delivery address.');
    }
    const locationFields = ['region', 'district', 'town', 'landmark'];
    for (const field of locationFields) {
        if (deliveryAddress[field] !== undefined &&
            (typeof deliveryAddress[field] !== 'string' || deliveryAddress[field].length > 100)) {
            throw new HttpsError('invalid-argument', 'The selected delivery location is invalid.');
        }
    }

    const contactPhone = typeof data.contactPhone === 'string' ? data.contactPhone.trim() : '';
    if (!/^[+0-9()\s-]{8,24}$/.test(contactPhone) || contactPhone.replace(/\D/g, '').length < 8) {
        throw new HttpsError('invalid-argument', 'Enter a valid delivery contact number.');
    }
    if ((data.recipientName !== undefined && typeof data.recipientName !== 'string') ||
        (data.notes !== undefined && typeof data.notes !== 'string')) {
        throw new HttpsError('invalid-argument', 'Recipient name and order notes must be text.');
    }
    const recipientName = typeof data.recipientName === 'string' ? data.recipientName.trim() : '';
    const notes = typeof data.notes === 'string' ? data.notes.trim() : '';
    if (isGuestOrder && !recipientName) {
        throw new HttpsError('invalid-argument', 'Enter the customer name for this guest order.');
    }
    const tipAmount = data.tipAmount === undefined ? 0 : data.tipAmount;
    if (data.needsCutlery !== undefined && typeof data.needsCutlery !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Cutlery preference must be true or false.');
    }
    if (recipientName.length > 100 || notes.length > 500 ||
        !Number.isSafeInteger(tipAmount) || tipAmount < 0 || tipAmount > 100000) {
        throw new HttpsError('invalid-argument', 'Recipient details, notes, or tip amount are invalid.');
    }
    if (!Number.isSafeInteger(data.expectedTotal) || data.expectedTotal < 0) {
        throw new HttpsError('invalid-argument', 'Review the current price before placing your order.');
    }
    const paymentMethod = data.paymentMethod || 'cash_on_delivery';
    const manualPaymentPhone = typeof data.manualPaymentPhone === 'string' ? data.manualPaymentPhone.trim() : '';
    const manualPaymentReference = typeof data.manualPaymentReference === 'string' ? data.manualPaymentReference.trim() : '';
    if (!['cash_on_delivery', 'mtn_manual', 'airtel_manual'].includes(paymentMethod)) {
        throw new HttpsError('invalid-argument', 'Choose a supported payment method.');
    }
    if (paymentMethod !== 'cash_on_delivery' &&
        (!/^[+0-9()\s-]{8,24}$/.test(manualPaymentPhone) ||
            manualPaymentPhone.replace(/\D/g, '').length < 8 ||
            manualPaymentReference.length < 3 ||
            manualPaymentReference.length > 120)) {
        throw new HttpsError('invalid-argument', 'Enter a valid Mobile Money number and transaction reference.');
    }
    const normalizedItems = normalizeRequestedOrderItems(items);
    const contactPhoneE164 = normalizePhoneNumber(contactPhone);
    if (!contactPhoneE164) throw new HttpsError('invalid-argument', 'Enter a valid contact number.');

    const orderInput = {
        merchantId,
        items: normalizedItems,
        deliveryAddress: deliveryAddress.fullAddress.trim(),
        deliveryLocationRegion: typeof deliveryAddress.region === 'string' ? deliveryAddress.region.trim() : '',
        deliveryLocationDistrict: typeof deliveryAddress.district === 'string' ? deliveryAddress.district.trim() : '',
        deliveryLocationTown: typeof deliveryAddress.town === 'string' ? deliveryAddress.town.trim() : '',
        deliveryLocationLandmark: typeof deliveryAddress.landmark === 'string' ? deliveryAddress.landmark.trim() : '',
        contactPhone,
        contactPhoneE164,
        recipientName,
        notes,
        tipAmount,
        needsCutlery: data.needsCutlery === true,
        expectedTotal: data.expectedTotal,
        paymentMethod,
        manualPaymentPhone: paymentMethod === 'cash_on_delivery' ? '' : manualPaymentPhone,
        manualPaymentReference: paymentMethod === 'cash_on_delivery' ? '' : manualPaymentReference
    };
    const payloadHash = createHash('sha256').update(JSON.stringify(orderInput)).digest('hex');
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const merchantPrivateRef = db.collection('merchantPrivate').doc(merchantId);
    const idempotencyRef = db.collection('orderRequests').doc(`${request.auth.uid}_${requestId}`);
    const sequenceDateKey = getKampalaDisplayDateKey();
    const sequenceRef = db.collection('orderSequences').doc(sequenceDateKey);

    const order = await db.runTransaction(async transaction => {
        const previousRequest = await transaction.get(idempotencyRef);
        if (previousRequest.exists) {
            const previousData = previousRequest.data();
            if (previousData.payloadHash !== payloadHash) {
                throw new HttpsError('already-exists', 'This order request ID was already used for different order details.');
            }
            return {
                id: previousData.orderId,
                repeated: true,
                subtotal: previousData.subtotal,
                deliveryFee: previousData.deliveryFee,
                tipAmount: previousData.tipAmount,
                total: previousData.total
            };
        }

        const sequenceSnapshot = await transaction.get(sequenceRef);
        const nextSequence = (Number(sequenceSnapshot.data()?.count) || 0) + 1;
        const orderId = `${sequenceDateKey}-${String(nextSequence).padStart(4, '0')}`;
        const orderRef = db.collection('orders').doc(orderId);
        transaction.set(sequenceRef, {
            count: nextSequence,
            dateKey: sequenceDateKey,
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });

        const currentKampalaTime = getKampalaDateTime();
        const [merchantSnapshot, merchantPrivateSnapshot, specialHoursSnapshot] = await Promise.all([
            transaction.get(merchantRef),
            transaction.get(merchantPrivateRef),
            transaction.get(merchantRef.collection('specialHours').doc(currentKampalaTime.date))
        ]);
        if (!merchantSnapshot.exists || !merchantPrivateSnapshot.exists) {
            throw new HttpsError('not-found', 'This restaurant is not available.');
        }
        const merchant = merchantSnapshot.data();
        const merchantPrivate = merchantPrivateSnapshot.data();
        validateOrderMerchant(merchant, merchantPrivate, specialHoursSnapshot.data());
        const quote = await priceOrderInTransaction(
            transaction, merchantRef, merchant, normalizedItems, tipAmount
        );
        if (quote.total !== data.expectedTotal) {
            throw new HttpsError('failed-precondition', 'The menu or delivery fee changed. Review the updated total and try again.');
        }
        if (!quote.minimumOrderMet) {
            throw new HttpsError('failed-precondition', 'The restaurant minimum order has not been met.');
        }
        const orderRecord = {
            customerUid: request.auth.uid,
            customerEmail: request.auth.token.email || '',
            merchantId,
            merchantOwnerUid: merchantPrivate.ownerUid,
            merchantName: String(merchant.name || ''),
            merchantPhone: String(merchant.phone || ''),
            managementMode: merchant.managementMode === 'admin_managed' ? 'admin_managed' : 'self_serve',
            merchantAddress: String(merchant.address || ''),
            merchantCoordinates: merchant.coordinates || null,
            deliveryAddress: deliveryAddress.fullAddress.trim(),
            deliveryLocationRegion: typeof deliveryAddress.region === 'string' ? deliveryAddress.region.trim() : '',
            deliveryLocationDistrict: typeof deliveryAddress.district === 'string' ? deliveryAddress.district.trim() : '',
            deliveryLocationTown: typeof deliveryAddress.town === 'string' ? deliveryAddress.town.trim() : '',
            deliveryLocationLandmark: typeof deliveryAddress.landmark === 'string' ? deliveryAddress.landmark.trim() : '',
            contactPhone,
            contactPhoneE164,
            recipientName,
            notes,
            needsCutlery: data.needsCutlery === true,
            items: quote.lines,
            subtotal: quote.subtotal,
            deliveryFee: quote.deliveryFee,
            tipAmount,
            total: quote.total,
            currency: 'UGX',
            paymentMethod,
            manualPayment: paymentMethod === 'cash_on_delivery' ? null : {
                provider: paymentMethod === 'mtn_manual' ? 'mtn' : 'airtel',
                phone: manualPaymentPhone,
                reference: manualPaymentReference,
                status: 'pending_admin_confirmation',
                confirmedAt: null,
                confirmedByUid: null
            },
            paymentStatus: paymentMethod === 'cash_on_delivery'
                ? 'pay_on_delivery'
                : 'pending_manual_confirmation',
            status: 'new',
            riderUid: null,
            ...getOrderQueueFields('new'),
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        };
        transaction.create(orderRef, orderRecord);
        updateDailyOrderAggregate(transaction, db, getKampalaDateKey(), {
            ordersCreated: 1,
            'statusCounts.new': 1
        });
        transaction.create(idempotencyRef, {
            orderId: orderRef.id,
            payloadHash,
            subtotal: quote.subtotal,
            deliveryFee: quote.deliveryFee,
            tipAmount,
            total: quote.total,
            createdAt: FieldValue.serverTimestamp()
        });
        return {
            id: orderRef.id,
            repeated: false,
            subtotal: quote.subtotal,
            deliveryFee: quote.deliveryFee,
            tipAmount,
            total: quote.total,
            merchantOwnerUid: merchantPrivate.ownerUid
        };
    });

    logger.info('Created cash-on-delivery order.', {
        orderId: order.id,
        customerUid: request.auth.uid,
        merchantId,
        repeated: order.repeated
    });
    if (!order.repeated) {
        await Promise.all([
            sendOperationalNotification(
                request.auth.uid,
                'customer-order-status',
                'Order placed',
                `Order ${order.id} was received and is waiting for merchant preparation.`,
                order.id
            ),
            sendOperationalNotification(
                order.merchantOwnerUid,
                'merchant-new-order',
                'New customer order',
                `Order ${order.id} is waiting in your live order inbox.`,
                order.id
            ),
            sendAdminQueueNotifications(
                'New customer order',
                `Order ${order.id} entered the merchant prep queue.`,
                order.id
            )
        ]);
    }
    return {
        id: order.id,
        repeated: order.repeated,
        subtotal: order.subtotal,
        deliveryFee: order.deliveryFee,
        tipAmount: order.tipAmount || 0,
        total: order.total
    };
});

export const createStaffManualOrder = onCall({ region, maxInstances: 10 }, async request => {
    const isAdmin = request.auth?.token?.role === 'admin';
    const staff = await requireStaffAccount(request, isAdmin ? 'admin' : 'merchant');
    const data = request.data;
    const merchantId = isAdmin ? data?.merchantId : staff.merchantId;
    const requestId = data?.requestId;
    const fulfillment = data?.fulfillment;
    const customerName = typeof data?.customerName === 'string' ? data.customerName.trim() : '';
    const contactPhone = typeof data?.phone === 'string' ? data.phone.trim() : '';
    const address = typeof data?.address === 'string' ? data.address.trim() : '';
    const requestedItems = data?.items;
    const payment = data?.payment;
    const expectedTotal = data?.expectedTotal;
    const notes = typeof data?.notes === 'string' ? data.notes.trim() : '';
    if (typeof merchantId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId) ||
        typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        !['dine-in', 'delivery'].includes(fulfillment) ||
        !customerName || customerName.length > 100 ||
        !/^[+0-9()\s-]{8,24}$/.test(contactPhone) ||
        !normalizePhoneNumber(contactPhone) ||
        address.length < 3 || address.length > 500 ||
        !Array.isArray(requestedItems) || requestedItems.length < 1 || requestedItems.length > 30 ||
        (data.notes !== undefined && typeof data.notes !== 'string') || notes.length > 500 ||
        (expectedTotal !== undefined && (!Number.isSafeInteger(expectedTotal) || expectedTotal < 0))) {
        throw new HttpsError('invalid-argument', 'Enter a valid customer, fulfilment, contact, address, menu selection, and UGX total.');
    }
    if (payment !== 'cash_on_delivery') {
        throw new HttpsError('failed-precondition', 'Mobile Money is not configured. Choose cash on delivery until a payment provider is enabled.');
    }
    const normalizedInput = requestedItems.map(item => {
        if (!item || typeof item !== 'object' ||
            typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 160 ||
            !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 30) {
            throw new HttpsError('invalid-argument', 'Each item must include an exact menu name and quantity from 1 to 30.');
        }
        return { name: item.name.trim(), quantity: item.quantity };
    });
    const contactPhoneE164 = normalizePhoneNumber(contactPhone);
    const payloadHash = createHash('sha256').update(JSON.stringify({
        merchantId,
        fulfillment,
        customerName,
        contactPhoneE164,
        address,
        items: normalizedInput,
        payment,
        expectedTotal: expectedTotal ?? null,
        notes
    })).digest('hex');
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const merchantPrivateRef = db.collection('merchantPrivate').doc(merchantId);
    const requestRef = db.collection('manualOrderRequests').doc(`${request.auth.uid}_${requestId}`);
    const sequenceDateKey = getKampalaDisplayDateKey();
    const sequenceRef = db.collection('orderSequences').doc(sequenceDateKey);
    const outcome = await db.runTransaction(async transaction => {
        const previousRequest = await transaction.get(requestRef);
        if (previousRequest.exists) {
            const previous = previousRequest.data();
            if (previous.payloadHash !== payloadHash) {
                throw new HttpsError('already-exists', 'This manual order request ID was already used.');
            }
            return { ...previous, repeated: true };
        }
        const sequenceSnapshot = await transaction.get(sequenceRef);
        const nextSequence = (Number(sequenceSnapshot.data()?.count) || 0) + 1;
        const orderId = `${sequenceDateKey}-${String(nextSequence).padStart(4, '0')}`;
        const orderRef = db.collection('orders').doc(orderId);
        transaction.set(sequenceRef, {
            count: nextSequence,
            dateKey: sequenceDateKey,
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        const [merchantSnapshot, privateSnapshot, menuSnapshot] = await Promise.all([
            transaction.get(merchantRef),
            transaction.get(merchantPrivateRef),
            transaction.get(merchantRef.collection('menuItems').where('active', '==', true).limit(500))
        ]);
        if (!merchantSnapshot.exists || !privateSnapshot.exists ||
            merchantSnapshot.data().status !== 'active' ||
            merchantSnapshot.data().orderingEnabled !== true ||
            merchantSnapshot.data().sampleData === true) {
            throw new HttpsError('failed-precondition', 'This business is not approved for orders.');
        }
        if (typeof privateSnapshot.data().ownerUid !== 'string' || !privateSnapshot.data().ownerUid) {
            throw new HttpsError('failed-precondition', 'This business does not have an assigned merchant owner.');
        }
        if (!isAdmin && privateSnapshot.data().ownerUid !== request.auth.uid) {
            throw new HttpsError('permission-denied', 'This order cannot be created for another business.');
        }
        const productsByName = new Map();
        menuSnapshot.docs
            .filter(document => document.data().inStock === true &&
                document.data().approvalStatus === 'approved' && document.data().deleted !== true)
            .forEach(document => {
                const key = String(document.data().name || '').trim().toLocaleLowerCase();
                if (!key) return;
                const matches = productsByName.get(key) || [];
                matches.push(document);
                productsByName.set(key, matches);
            });
        const normalizedItems = normalizedInput.map(item => {
            const matches = productsByName.get(item.name.toLocaleLowerCase()) || [];
            if (matches.length !== 1) {
                throw new HttpsError('failed-precondition',
                    matches.length ? `The menu item “${item.name}” is ambiguous. Use a unique item name.` :
                        `The menu item “${item.name}” is unavailable or out of stock.`);
            }
            return { productId: matches[0].id, quantity: item.quantity };
        });
        const merchant = merchantSnapshot.data();
        const merchantPrivate = privateSnapshot.data();
        const pricingMerchant = {
            ...merchant,
            deliveryFee: fulfillment === 'delivery' ? merchant.deliveryFee : 0
        };
        const quote = await priceOrderInTransaction(
            transaction, merchantRef, pricingMerchant, normalizedItems, 0
        );
        if (fulfillment === 'delivery' && !quote.minimumOrderMet) {
            throw new HttpsError('failed-precondition', 'The delivery minimum order has not been met.');
        }
        if (expectedTotal !== undefined && quote.total !== expectedTotal) {
            throw new HttpsError('failed-precondition', 'The menu total changed. Review the current UGX amount and try again.');
        }
        const orderRecord = {
            customerUid: null,
            customerName,
            customerEmail: '',
            merchantId,
            merchantOwnerUid: merchantPrivate.ownerUid,
            merchantName: String(merchant.name || ''),
            merchantPhone: String(merchant.phone || ''),
            managementMode: merchant.managementMode === 'admin_managed' ? 'admin_managed' : 'self_serve',
            merchantAddress: String(merchant.address || ''),
            merchantCoordinates: merchant.coordinates || null,
            deliveryAddress: address,
            fulfillment,
            contactPhone,
            contactPhoneE164,
            recipientName: customerName,
            notes,
            items: quote.lines,
            subtotal: quote.subtotal,
            deliveryFee: quote.deliveryFee,
            tipAmount: 0,
            total: quote.total,
            currency: 'UGX',
            paymentMethod: 'cash_on_delivery',
            source: isAdmin ? 'admin_manual' : 'merchant_walk_in',
            createdByUid: request.auth.uid,
            status: 'new',
            riderUid: null,
            ...getOrderQueueFields('new'),
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            statusHistory: [{
                status: 'new',
                at: new Date().toISOString(),
                actorUid: request.auth.uid,
                actorRole: isAdmin ? 'admin' : 'merchant'
            }]
        };
        transaction.create(orderRef, orderRecord);
        updateDailyOrderAggregate(transaction, db, getKampalaDateKey(), {
            ordersCreated: 1,
            'statusCounts.new': 1
        });
        transaction.create(requestRef, {
            orderId: orderRef.id,
            merchantId,
            total: quote.total,
            payloadHash,
            createdAt: FieldValue.serverTimestamp()
        });
        appendOrderActionLog(transaction, orderRef, {
            action: isAdmin ? 'admin_manual_order_created' : 'merchant_walk_in_order_created',
            actorUid: request.auth.uid,
            actorRole: isAdmin ? 'admin' : 'merchant',
            actorName: staff.displayName,
            fromStatus: '',
            toStatus: 'new'
        });
        return {
            orderId: orderRef.id,
            merchantId,
            total: quote.total,
            subtotal: quote.subtotal,
            deliveryFee: quote.deliveryFee,
            merchantOwnerUid: merchantPrivate.ownerUid,
            repeated: false
        };
    });
    if (!outcome.repeated) {
        await Promise.all([
            sendOperationalNotification(
                outcome.merchantOwnerUid,
                'merchant-new-order',
                'New manual order',
                `Order ${outcome.orderId} is waiting in your live order inbox.`,
                outcome.orderId
            ),
            sendAdminQueueNotifications(
                'New manual order',
                `Order ${outcome.orderId} entered the merchant prep queue.`,
                outcome.orderId
            )
        ]);
    }
    return {
        id: outcome.orderId,
        merchantId: outcome.merchantId,
        total: outcome.total,
        subtotal: outcome.subtotal,
        deliveryFee: outcome.deliveryFee,
        repeated: outcome.repeated
    };
});

export const listCustomerOrders = onCall({ region, maxInstances: 10 }, async request => {
    const authError = getCustomerOrderAuthError(request.auth);
    if (authError === 'unauthenticated') {
        throw new HttpsError('unauthenticated', 'Sign in or place an order as a guest to view orders.');
    }
    if (authError) {
        throw new HttpsError('permission-denied', 'Only customer accounts can view customer order history.');
    }

    const db = getFirestore();
    const orderQueries = [
        db.collection('orders')
            .where('customerUid', '==', request.auth.uid)
            .orderBy('createdAt', 'desc')
            .limit(50)
            .get()
    ];
    const verifiedPhone = normalizePhoneNumber(request.auth.token.phone_number || '');
    if (verifiedPhone) {
        orderQueries.push(
            db.collection('orders')
                .where('contactPhoneE164', '==', verifiedPhone)
                .limit(50)
                .get()
        );
    }
    const snapshots = await Promise.all(orderQueries);
    const documentsById = new Map();
    snapshots.forEach(snapshot => snapshot.docs.forEach(document => documentsById.set(document.id, document)));
    const orderDocuments = [...documentsById.values()]
        .sort((left, right) =>
            (right.data().createdAt?.toMillis?.() || 0) - (left.data().createdAt?.toMillis?.() || 0)
        )
        .slice(0, 50);
    return {
        orders: await Promise.all(orderDocuments.map(async document => {
            const order = document.data();
            const activeDelivery = ['accepted', 'picked-up', 'in-transit'].includes(order.status);
            const riderSnapshot = activeDelivery && typeof order.riderUid === 'string'
                ? await db.collection('riderProfiles').doc(order.riderUid).get()
                : null;
            const rider = riderSnapshot?.data();
            const lastLocationAt = rider?.lastLocationAt?.toDate?.() || null;
            const locationIsFresh = lastLocationAt && Date.now() - lastLocationAt.getTime() <= 120000;
            return {
                id: document.id,
                merchantName: order.merchantName || '',
                items: Array.isArray(order.items) ? order.items.map(item => ({
                    name: String(item.name || ''),
                    quantity: Number.isSafeInteger(item.quantity) ? item.quantity : 0,
                    addons: Array.isArray(item.addons) ? item.addons.map(addon => ({
                        name: String(addon.name || ''),
                        unitPrice: Number.isSafeInteger(addon.unitPrice) ? addon.unitPrice : 0
                    })) : []
                })) : [],
                deliveryAddress: order.deliveryAddress || '',
                fulfillment: order.fulfillment || 'delivery',
                deliveryLocationRegion: order.deliveryLocationRegion || '',
                deliveryLocationDistrict: order.deliveryLocationDistrict || '',
                deliveryLocationTown: order.deliveryLocationTown || '',
                deliveryLocationLandmark: order.deliveryLocationLandmark || '',
                total: order.total,
                currency: order.currency || 'UGX',
                status: order.status || 'new',
                statusHistory: Array.isArray(order.statusHistory)
                    ? order.statusHistory.slice(-20).map(event => ({
                        status: String(event.status || ''),
                        at: String(event.at || ''),
                        ...(event.reason ? { reason: String(event.reason).slice(0, 300) } : {})
                    }))
                    : [],
                riderLocation: locationIsFresh && rider?.location
                    ? {
                        latitude: rider.location.latitude,
                        longitude: rider.location.longitude,
                        updatedAt: lastLocationAt.toISOString()
                    }
                    : null,
                createdAt: order.createdAt?.toDate?.().toISOString() || null,
                updatedAt: order.updatedAt?.toDate?.().toISOString() || null
            };
        }))
    };
});

export const listMerchantOrders = onCall({ region, maxInstances: 10 }, async request => {
    const merchantStaff = await requireStaffAccount(request, 'merchant');
    const merchantId = await resolveMerchantStaffBusinessId(request, merchantStaff);

    const snapshot = await getFirestore()
        .collection('orders')
        .where('merchantId', '==', merchantId)
        .orderBy('createdAt', 'desc')
        .limit(100)
        .get();
    return {
        orders: snapshot.docs.map(document => {
            const order = document.data();
            return {
                id: document.id,
                merchantId: order.merchantId || '',
                customerName: order.recipientName || '',
                contactPhone: order.contactPhone || '',
                items: Array.isArray(order.items) ? order.items : [],
                deliveryAddress: order.deliveryAddress || '',
                fulfillment: order.fulfillment || 'delivery',
                deliveryLocationRegion: order.deliveryLocationRegion || '',
                deliveryLocationDistrict: order.deliveryLocationDistrict || '',
                deliveryLocationTown: order.deliveryLocationTown || '',
                deliveryLocationLandmark: order.deliveryLocationLandmark || '',
                merchantAddress: order.merchantAddress || '',
                notes: order.notes || '',
                needsCutlery: order.needsCutlery === true,
                subtotal: order.subtotal,
                deliveryFee: order.deliveryFee,
                tipAmount: order.tipAmount,
                total: order.total,
                currency: order.currency || 'UGX',
                status: order.status || 'new',
                cancellationReason: order.cancellationReason || '',
                statusHistory: Array.isArray(order.statusHistory)
                    ? order.statusHistory.slice(-20).map(entry => ({
                        status: entry.status || '',
                        at: entry.at || null,
                        actorRole: entry.actorRole || '',
                        reason: entry.reason || ''
                    }))
                    : [],
                adminAccepted: wasAdminAcceptedOrder(order),
                createdAt: order.createdAt?.toDate?.().toISOString() || null
            };
        })
    };
});

export const updateMerchantOrderStatus = onCall({ region, maxInstances: 10 }, async request => {
    const merchantStaff = await requireStaffAccount(request, 'merchant');
    const merchantId = await resolveMerchantStaffBusinessId(request, merchantStaff);

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Order update details are required.');
    }
    const { orderId, status } = data;
    if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(orderId) ||
        !['preparing', 'ready', 'cancelled'].includes(status)) {
        throw new HttpsError('invalid-argument', 'Order ID or requested status is invalid.');
    }
    const reason = typeof data.cancelReason === 'string' ? data.cancelReason.trim() : '';
    if (data.cancelReason !== undefined && typeof data.cancelReason !== 'string') {
        throw new HttpsError('invalid-argument', 'Cancellation reason must be text.');
    }
    if (reason.length > 300) throw new HttpsError('invalid-argument', 'Cancellation reason must be 300 characters or fewer.');

    const db = getFirestore();
    const orderRef = db.collection('orders').doc(orderId);
    const outcome = await db.runTransaction(async transaction => {
        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This order does not exist.');
        const order = orderSnapshot.data();
        if (order.merchantId !== merchantId) {
            throw new HttpsError('permission-denied', 'This order belongs to another business.');
        }
        if (order.status === status) return { orderId, status, repeated: true };

        if (!canTransitionOrderStatus('merchant', order.status, status)) {
            throw new HttpsError('failed-precondition', `An order cannot move from ${order.status} to ${status}.`);
        }
        if (order.status === 'preparing' && !wasAdminAcceptedOrder(order)) {
            throw new HttpsError('failed-precondition', 'A merchant can continue this order only after an app admin accepts it.');
        }
        transaction.update(orderRef, {
            status,
            ...getOrderQueueFields(status),
            ...(status === 'cancelled' ? { cancellationReason: reason || 'Cancelled by merchant.' } : {}),
            statusHistory: appendOrderStatusHistory(order, status, request.auth.uid, 'merchant', reason),
            updatedAt: FieldValue.serverTimestamp()
        });
        updateOrderStatusAggregate(transaction, db, order, status);
        appendOrderActionLog(transaction, orderRef, {
            action: status,
            actorUid: request.auth.uid,
            actorRole: 'merchant',
            actorName: merchantStaff.displayName,
            fromStatus: order.status,
            toStatus: status,
            reason
        });
        return {
            orderId,
            status,
            repeated: false,
            customerUid: order.customerUid
        };
    });
    if (!outcome.repeated) {
        await Promise.all([
            sendOperationalNotification(
                outcome.customerUid,
                'customer-order-status',
                'Order update',
                `Order ${orderId} is now ${status.replace('-', ' ')}.`,
                orderId
            ),
            sendAdminQueueNotifications(
                'Merchant queue update',
                `Order ${orderId} moved to ${status.replace('-', ' ')}.`,
                orderId
            )
        ]);
    }
    return { orderId, status, repeated: outcome.repeated };
});

export const listAdminOperationalOrders = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'dashboard');
    const snapshot = await getFirestore().collection('orders')
        .orderBy('createdAt', 'desc')
        .limit(100)
        .get();
    return {
        orders: snapshot.docs.map(document => {
            const order = document.data();
            return {
                id: document.id,
                merchantId: order.merchantId || '',
                merchantName: order.merchantName || '',
                merchantPhone: order.merchantPhone || '',
                managementMode: order.managementMode === 'admin_managed' ? 'admin_managed' : 'self_serve',
                customerName: order.recipientName || '',
                contactPhone: order.contactPhone || '',
                items: Array.isArray(order.items) ? order.items : [],
                deliveryAddress: order.deliveryAddress || '',
                notes: order.notes || '',
                subtotal: order.subtotal,
                deliveryFee: order.deliveryFee,
                total: order.total,
                currency: order.currency || 'UGX',
                paymentMethod: order.paymentMethod || '',
                status: order.status || 'new',
                adminAccepted: wasAdminAcceptedOrder(order),
                riderUid: order.riderUid || '',
                adminForcedAssignment: order.adminForcedAssignment === true,
                riderOfferExpiresAt: timestampToIso(order.riderOfferExpiresAt),
                createdAt: timestampToIso(order.createdAt),
                updatedAt: timestampToIso(order.updatedAt)
            };
        })
    };
});

export const getAdminDashboardSummary = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'dashboard');
    const db = getFirestore();
    const range = [7, 30, 90].includes(Number(request.data?.range))
        ? Number(request.data.range)
        : 7;
    const rangeStart = new Date();
    rangeStart.setDate(rangeStart.getDate() - (range - 1));
    const rangeKeys = Array.from({ length: range }, (_, index) => {
        const date = new Date(rangeStart);
        date.setDate(rangeStart.getDate() + index);
        return getKampalaDateKey(date);
    });
    const count = async query => (await query.count().get()).data().count;
    const [
        staff, admins, riders, merchants, activeMerchants, pendingMerchants,
        customers, customerProfiles, onlineRiders, verifiedRiders,
        businessCategories, activeBusinessCategories, menuCategories, activeMenuCategories,
        locations, activeLocations, globalMenu, activeGlobalMenu,
        merchantMenu, payoutRequests, pendingPayouts,
        ordersSnapshot,
        merchantMenuSnapshot,
        analyticsSnapshot
    ] = await Promise.all([
        count(db.collection('staffDirectory')),
        count(db.collection('staffDirectory').where('role', '==', 'admin')),
        count(db.collection('staffDirectory').where('role', '==', 'rider')),
        count(db.collection('merchants')),
        count(db.collection('merchants').where('status', '==', 'active')),
        count(db.collection('merchants').where('status', '==', 'pending')),
        count(db.collection('adminCustomerDirectory')),
        count(db.collection('customerProfiles')),
        count(db.collection('riderProfiles').where('availability', '==', 'online')),
        count(db.collection('riderProfiles').where('verificationStatus', '==', 'verified')),
        count(db.collection(categoryCollection).where('kind', '==', 'business')),
        count(db.collection(categoryCollection).where('kind', '==', 'business').where('active', '==', true)),
        count(db.collection(categoryCollection).where('kind', '==', 'cuisine')),
        count(db.collection(categoryCollection).where('kind', '==', 'cuisine').where('active', '==', true)),
        count(db.collection(deliveryLocationCollection)),
        count(db.collection(deliveryLocationCollection).where('active', '==', true)),
        count(db.collection('globalMenuItems')),
        count(db.collection('globalMenuItems').where('active', '==', true)),
        count(db.collectionGroup('menuItems')),
        count(db.collection('staffPayoutRequests')),
        count(db.collection('staffPayoutRequests').where('status', '==', 'pending_admin_review')),
        db.collection('orders').orderBy('createdAt', 'desc').limit(200).get(),
        db.collectionGroup('menuItems').get(),
        db.collection('analyticsDaily').where('__name__', '>=', rangeKeys[0])
            .where('__name__', '<=', rangeKeys.at(-1)).get()
    ]);
    const activeMerchantMenu = merchantMenuSnapshot.docs.filter(document =>
        document.data().active === true
    ).length;
    const orders = ordersSnapshot.docs.map(document => ({ id: document.id, ...document.data() }));
    const analytics = analyticsSnapshot.docs.map(document => ({
        date: document.id,
        ...document.data()
    })).sort((left, right) => left.date.localeCompare(right.date));
    const delivered = orders.filter(order => order.status === 'delivered');
    const liveStatuses = ['new', 'preparing', 'ready', 'offered', 'accepted', 'picked-up', 'in-transit'];
    const now = Date.now();
    return {
        counts: {
            staff, admins, riders, merchants, activeMerchants, pendingMerchants,
            customers, customerProfiles, onlineRiders, verifiedRiders,
            businessCategories, activeBusinessCategories, menuCategories, activeMenuCategories,
            locations, activeLocations, globalMenu, activeGlobalMenu,
            merchantMenu, activeMerchantMenu, payoutRequests, pendingPayouts
        },
        operational: {
            latestOrders: orders.length,
            liveOrders: orders.filter(order => liveStatuses.includes(order.status)).length,
            readyOrders: orders.filter(order => ['ready', 'offered'].includes(order.status)).length,
            deliveredOrders: delivered.length,
            cancelledOrders: orders.filter(order => ['cancelled', 'incident', 'failed'].includes(order.status)).length,
            lateOrders: orders.filter(order =>
                liveStatuses.includes(order.status) &&
                now - (order.updatedAt?.toMillis?.() || order.createdAt?.toMillis?.() || now) > 30 * 60 * 1000
            ).length,
            deliveredRevenue: delivered.reduce((sum, order) => sum + (Number(order.total) || 0), 0),
            averageOrderValue: orders.length
                ? Math.round(orders.reduce((sum, order) => sum + (Number(order.total) || 0), 0) / orders.length)
                : 0
        },
        analytics,
        generatedAt: new Date().toISOString(),
        sourceLimit: 200
    };
});

export const listAdminAudit = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'audit');
    const snapshot = await getFirestore().collection('adminAuditLog')
        .orderBy('createdAt', 'desc')
        .limit(100)
        .get();
    return {
        actions: snapshot.docs.map(document => {
            const action = document.data();
            return {
                id: document.id,
                action: String(action.action || ''),
                target: String(action.target || ''),
                actorUid: String(action.actorUid || ''),
                actorRole: String(action.actorRole || ''),
                details: action.details || {},
                createdAt: timestampToIso(action.createdAt)
            };
        })
    };
});

export const listAdminOrderActionLogs = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'orders');
    const orderId = validateOrderId(request.data?.orderId);
    const orderRef = getFirestore().collection('orders').doc(orderId);
    const [orderSnapshot, actionSnapshot] = await Promise.all([
        orderRef.get(),
        orderRef.collection('actionLogs').orderBy('timestamp', 'desc').limit(50).get()
    ]);
    if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This order does not exist.');
    return {
        actions: actionSnapshot.docs.map(document => {
            const action = document.data();
            return {
                id: document.id,
                action: String(action.action || ''),
                performedByRole: String(action.performedByRole || ''),
                actorName: String(action.actorName || ''),
                fromStatus: String(action.fromStatus || ''),
                toStatus: String(action.toStatus || ''),
                reason: String(action.reason || ''),
                cashAmount: Number.isSafeInteger(action.cashAmount) ? action.cashAmount : null,
                currency: String(action.currency || 'UGX'),
                timestamp: timestampToIso(action.timestamp)
            };
        })
    };
});

export const confirmManualPayment = onCall({ region, maxInstances: 10 }, async request => {
    const administrator = await requireAdminPermission(request, 'orders');
    const orderId = request.data?.orderId;
    const decision = request.data?.decision;
    const reference = typeof request.data?.reference === 'string' ? request.data.reference.trim() : '';
    if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(orderId) ||
        !['confirmed', 'rejected'].includes(decision) ||
        (decision === 'confirmed' && (!reference || reference.length > 120))) {
        throw new HttpsError('invalid-argument', 'Choose a manual payment order and provide an approved provider reference.');
    }
    const orderRef = getFirestore().collection('orders').doc(orderId);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(orderRef);
        if (!snapshot.exists) throw new HttpsError('not-found', 'The order could not be found.');
        const order = snapshot.data();
        if (!['mtn_manual', 'airtel_manual'].includes(order.paymentMethod) ||
            order.paymentStatus !== 'pending_manual_confirmation') {
            throw new HttpsError('failed-precondition', 'This order does not have a pending manual payment.');
        }
        transaction.update(orderRef, {
            paymentStatus: decision === 'confirmed' ? 'confirmed_manual' : 'rejected_manual',
            manualPayment: {
                ...(order.manualPayment || {}),
                status: decision,
                confirmedAt: decision === 'confirmed' ? FieldValue.serverTimestamp() : null,
                confirmedByUid: decision === 'confirmed' ? request.auth.uid : null,
                confirmedByName: decision === 'confirmed' ? (administrator.displayName || '') : '',
                adminReference: decision === 'confirmed' ? reference : ''
            },
            updatedAt: FieldValue.serverTimestamp()
        });
    });
    return { orderId, paymentStatus: decision === 'confirmed' ? 'confirmed_manual' : 'rejected_manual' };
});

export const adminOverrideOrder = onCall({ region, maxInstances: 5 }, async request => {
    const administrator = await requireAdminPermission(request, 'orders');
    const orderId = validateOrderId(request.data?.orderId);
    const action = request.data?.action;
    const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim() : '';
    const cashAmount = request.data?.cashAmount;
    const allowedActions = ['accept', 'ready', 'arrived', 'picked-up', 'in-transit', 'delivered', 'cancelled'];
    if (!allowedActions.includes(action) || reason.length > 300) {
        throw new HttpsError('invalid-argument', 'Choose a valid order action and provide a note of 300 characters or fewer.');
    }
    if (action === 'cancelled' && reason.length < 3) {
        throw new HttpsError('invalid-argument', 'A short reason is required to cancel an order.');
    }

    const db = getFirestore();
    const orderRef = db.collection('orders').doc(orderId);
    const outcome = await db.runTransaction(async transaction => {
        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This order does not exist.');
        const order = orderSnapshot.data();
        const nextStatus = getAdminOverrideStatus(action, order.status);
        if (!nextStatus) {
            throw new HttpsError('failed-precondition', `The ${action} override is not valid while the order is ${order.status}.`);
        }
        if (action === 'accept' && order.status === 'preparing' && nextStatus === 'preparing') {
            const alreadyAccepted = wasAdminAcceptedOrder(order);
            if (alreadyAccepted) {
                throw new HttpsError('failed-precondition', 'This order has already been accepted by an app admin.');
            }
        }
        const riderUid = typeof order.riderUid === 'string' ? order.riderUid : '';
        const mustReleaseRider = ['cancelled', 'delivered'].includes(nextStatus) && riderUid;
        const riderProfileRef = mustReleaseRider ? db.collection('riderProfiles').doc(riderUid) : null;
        const riderProfileSnapshot = riderProfileRef
            ? await transaction.get(riderProfileRef)
            : null;

        const isCashOnDelivery = order.paymentMethod === 'cash_on_delivery';
        if (nextStatus === 'delivered' && isCashOnDelivery &&
            (!Number.isSafeInteger(cashAmount) || cashAmount !== order.total)) {
            throw new HttpsError('invalid-argument', 'Confirm the full UGX cash-on-delivery amount before marking this order delivered.');
        }
        if (cashAmount !== undefined && (!Number.isSafeInteger(cashAmount) || cashAmount < 0 || cashAmount > 100000000)) {
            throw new HttpsError('invalid-argument', 'The cash amount must be a valid whole UGX amount.');
        }
        if (nextStatus !== 'delivered' && cashAmount !== undefined) {
            throw new HttpsError('invalid-argument', 'Cash can only be logged when an order is marked delivered.');
        }
        if (nextStatus === 'delivered' && !isCashOnDelivery && cashAmount !== undefined) {
            throw new HttpsError('failed-precondition', 'This order is not a cash-on-delivery order.');
        }
        if (riderProfileRef && riderProfileSnapshot?.data()?.activeOrderId === orderId) {
            transaction.update(riderProfileRef, {
                activeOrderId: FieldValue.delete(),
                ...(nextStatus === 'cancelled' ? { availability: 'offline' } : {}),
                updatedAt: FieldValue.serverTimestamp()
            });
        }

        transaction.update(orderRef, {
            status: nextStatus,
            ...(action === 'accept'
                ? {
                    adminAcceptedAt: FieldValue.serverTimestamp(),
                    adminAcceptedByUid: request.auth.uid
                }
                : {}),
            ...getOrderQueueFields(nextStatus),
            ...(nextStatus === 'cancelled' ? { cancellationReason: reason } : {}),
            ...(nextStatus === 'delivered' && isCashOnDelivery
                ? { codCashCollected: true, codCashCollectedAt: FieldValue.serverTimestamp() }
                : {}),
            ...(nextStatus === 'cancelled' || nextStatus === 'delivered'
                ? { riderUid: nextStatus === 'delivered' ? order.riderUid || null : null }
                : {}),
            ...(nextStatus === 'cancelled' || nextStatus === 'delivered'
                ? { riderOfferExpiresAt: FieldValue.delete(), adminForcedAssignment: false }
                : {}),
            statusHistory: appendOrderStatusHistory(order, nextStatus, request.auth.uid, 'admin', reason),
            updatedAt: FieldValue.serverTimestamp()
        });
        updateOrderStatusAggregate(transaction, db, order, nextStatus);
        const actionLogId = appendOrderActionLog(transaction, orderRef, {
            action,
            actorUid: request.auth.uid,
            actorRole: 'admin',
            actorName: administrator.displayName,
            fromStatus: order.status,
            toStatus: nextStatus,
            reason,
            ...(nextStatus === 'delivered' && isCashOnDelivery ? { cashAmount } : {})
        });
        return {
            orderId,
            status: nextStatus,
            customerUid: order.customerUid,
            merchantOwnerUid: order.merchantOwnerUid,
            actionLogId
        };
    });
    await Promise.all([
        sendOperationalNotification(
            outcome.customerUid,
            'customer-order-status',
            'Order update',
            `Order ${orderId} is now ${outcome.status.replace('-', ' ')}.`,
            orderId
        ),
        sendOperationalNotification(
            outcome.merchantOwnerUid,
            'merchant-order-update',
            'Admin order update',
            `Order ${orderId} moved to ${outcome.status.replace('-', ' ')}.`,
            orderId
        ),
        sendAdminQueueNotifications(
            'Admin queue update',
            `Order ${orderId} moved to ${outcome.status.replace('-', ' ')}.`,
            orderId
        )
    ]);
    return outcome;
});

export const listAdminOperationalRiders = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'riders');
    const db = getFirestore();
    const staffSnapshot = await db.collection('staffDirectory')
        .where('role', '==', 'rider')
        .limit(200)
        .get();
    const riders = await Promise.all(staffSnapshot.docs.map(async document => {
        const staff = document.data();
        const profileSnapshot = await db.collection('riderProfiles').doc(document.id).get();
        const profile = profileSnapshot.data() || {};
        const lastLocationAt = profile.lastLocationAt?.toDate?.() || null;
        const locationMode = profile.locationMode || (lastLocationAt ? 'liveGps' : 'savedArea');
        const liveLocationFresh = lastLocationAt && Date.now() - lastLocationAt.getTime() <= 120000;
        const online = staff.status === 'active' &&
            profile.availability === 'online' &&
            (locationMode === 'savedArea'
                ? Boolean(String(profile.serviceArea || staff.serviceArea || '').trim())
                : liveLocationFresh);
        return {
            uid: document.id,
            name: staff.displayName || '',
            email: staff.email || '',
            phoneNumber: staff.phoneNumber || '',
            vehicle: profile.vehicle || staff.vehicle || '',
            numberPlate: profile.numberPlate || '',
            serviceArea: profile.serviceArea || staff.serviceArea || '',
            cashFloatLimit: Number.isSafeInteger(profile.cashFloatLimit) ? profile.cashFloatLimit : 0,
            verificationStatus: profile.verificationStatus || 'pending',
            dispatchEligible: profile.dispatchEligible === true,
            kycDocuments: Object.fromEntries(Object.entries(profile.kycDocuments || {}).map(([type, document]) => [
                type,
                {
                    storagePath: document.storagePath || '',
                    expiry: document.expiry || '',
                    status: document.status || 'pending',
                    uploadedAt: timestampToIso(document.uploadedAt)
                }
            ])),
            status: staff.status || 'unknown',
            availability: online ? 'online' : 'offline',
            locationMode: online ? locationMode : 'offline',
            lastLocationAt: timestampToIso(profile.lastLocationAt),
            activeOrderId: profile.activeOrderId || ''
        };
    }));
    return { riders };
});

export const recordRiderKycDocument = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'rider');
    const data = request.data || {};
    const documentType = data.documentType;
    const storagePath = typeof data.storagePath === 'string' ? data.storagePath : '';
    const expiry = typeof data.expiry === 'string' ? data.expiry : '';
    const userUid = request.auth.uid;
    if (!['nin', 'permit', 'selfie'].includes(documentType) ||
        !storagePath.startsWith(`rider-kyc/${userUid}/${documentType}-`) ||
        !new RegExp(`^rider-kyc/${userUid}/${documentType}-[0-9]{10,}\\.(jpg|png|webp)$`).test(storagePath) ||
        (documentType === 'permit' &&
            (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Date.parse(`${expiry}T23:59:59Z`) < Date.now())) ||
        (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry))) {
        throw new HttpsError('invalid-argument', 'Choose a supported KYC document and provide a valid future permit expiry when required.');
    }
    const file = getStorage().bucket().file(storagePath);
    const [metadata] = await file.getMetadata();
    if (!String(metadata.contentType || '').startsWith('image/') ||
        Number(metadata.size) < 1 || Number(metadata.size) > 1000000) {
        throw new HttpsError('failed-precondition', 'The uploaded KYC document is missing, unsupported, or too large.');
    }
    const profileRef = getFirestore().collection('riderProfiles').doc(userUid);
    await profileRef.set({
        kycDocuments: {
            [documentType]: {
                storagePath,
                expiry,
                status: 'pending',
                uploadedAt: FieldValue.serverTimestamp()
            }
        },
        verificationStatus: 'pending',
        dispatchEligible: false,
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return { documentType, status: 'pending' };
});

export const uploadAdminRiderKycDocument = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'riders');
    const data = request.data || {};
    const riderUid = data.riderUid;
    const documentType = data.documentType;
    const expiry = typeof data.expiry === 'string' ? data.expiry : '';
    const dataUrl = data.dataUrl;
    if (typeof riderUid !== 'string' || riderUid.length < 1 || riderUid.length > 128 ||
        !['nin', 'permit'].includes(documentType) ||
        typeof dataUrl !== 'string' || dataUrl.length > 1400000 ||
        !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl) ||
        (documentType === 'permit' &&
            (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Date.parse(`${expiry}T23:59:59Z`) < Date.now()))) {
        throw new HttpsError('invalid-argument', 'Choose a compressed NIN or permit photo and a valid future permit expiry.');
    }
    const riderSnapshot = await getFirestore().collection('staffDirectory').doc(riderUid).get();
    if (!riderSnapshot.exists || riderSnapshot.data().role !== 'rider') {
        throw new HttpsError('not-found', 'The rider account could not be found.');
    }
    const image = Buffer.from(dataUrl.slice('data:image/jpeg;base64,'.length), 'base64');
    if (image.length < 1 || image.length > 1000000) {
        throw new HttpsError('invalid-argument', 'The compressed KYC image must be no larger than 1 MB.');
    }
    const token = randomBytes(16).toString('hex');
    const path = `rider-kyc/${riderUid}/${documentType}-${Date.now()}.jpg`;
    await getStorage().bucket().file(path).save(image, {
        resumable: false,
        metadata: {
            contentType: 'image/jpeg',
            metadata: { firebaseStorageDownloadTokens: token, documentType, expiry }
        }
    });
    await getFirestore().collection('riderProfiles').doc(riderUid).set({
        kycDocuments: {
            [documentType]: {
                storagePath: path,
                expiry,
                status: 'pending',
                uploadedAt: FieldValue.serverTimestamp()
            }
        },
        verificationStatus: 'pending',
        dispatchEligible: false,
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return { documentType, storagePath: path, status: 'pending' };
});

export const updateOperationalRider = onCall({ region, maxInstances: 10 }, async request => {
    await requireAdminPermission(request, 'riders');
    const data = request.data || {};
    const riderUid = typeof data.riderUid === 'string' ? data.riderUid.trim() : '';
    const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    const phoneNumber = typeof data.phoneNumber === 'string' ? data.phoneNumber.trim() : '';
    const vehicle = typeof data.vehicle === 'string' ? data.vehicle.trim() : '';
    const numberPlate = typeof data.numberPlate === 'string' ? data.numberPlate.trim() : '';
    const serviceArea = typeof data.serviceArea === 'string' ? data.serviceArea.trim() : '';
    const cashFloatLimit = Number(data.cashFloatLimit);
    if (!riderUid || riderUid.length > 128 || !displayName || displayName.length > 100 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
        !/^[+0-9()\s-]{8,24}$/.test(phoneNumber) || phoneNumber.replace(/\D/g, '').length < 8 ||
        !['Motorcycle', 'Car', 'Bicycle'].includes(vehicle) || numberPlate.length > 30 ||
        !serviceArea || serviceArea.length > 160 || !Number.isSafeInteger(cashFloatLimit) ||
        cashFloatLimit < 0 || cashFloatLimit > 100000000) {
        throw new HttpsError('invalid-argument', 'Enter valid rider name, email, phone, vehicle, area, and COD float details.');
    }
    const auth = getAuth();
    const db = getFirestore();
    const staffRef = db.collection('staffDirectory').doc(riderUid);
    const profileRef = db.collection('riderProfiles').doc(riderUid);
    const [staffSnapshot, profileSnapshot] = await Promise.all([staffRef.get(), profileRef.get()]);
    if (!staffSnapshot.exists || staffSnapshot.data().role !== 'rider' || !profileSnapshot.exists) {
        throw new HttpsError('not-found', 'The rider account could not be found.');
    }
    await auth.updateUser(riderUid, { email, displayName, phoneNumber });
    await db.runTransaction(async transaction => {
        transaction.set(staffRef, {
            email,
            displayName,
            phoneNumber,
            vehicle,
            serviceArea,
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        transaction.set(profileRef, {
            vehicle,
            numberPlate,
            serviceArea,
            cashFloatLimit,
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
    });
    await writeAdminAudit(db, request, 'rider_profile_updated', riderUid, {
        displayName,
        email,
        phoneNumber,
        vehicle,
        numberPlate,
        serviceArea,
        cashFloatLimit
    });
    return { riderUid, updated: true };
});

export const reviewOperationalRider = onCall({ region, maxInstances: 10 }, async request => {
    const administrator = await requireAdminPermission(request, 'riders');
    const riderUid = request.data?.riderUid;
    const decision = request.data?.decision;
    if (typeof riderUid !== 'string' || riderUid.length < 1 || riderUid.length > 128 ||
        !['verify', 'reject'].includes(decision)) {
        throw new HttpsError('invalid-argument', 'Choose a rider and a valid verification decision.');
    }
    const db = getFirestore();
    const staffRef = db.collection('staffDirectory').doc(riderUid);
    const profileRef = db.collection('riderProfiles').doc(riderUid);
    const outcome = await db.runTransaction(async transaction => {
        const [staffSnapshot, profileSnapshot] = await Promise.all([
            transaction.get(staffRef),
            transaction.get(profileRef)
        ]);
        if (!staffSnapshot.exists || staffSnapshot.data().role !== 'rider' ||
            !profileSnapshot.exists) {
            throw new HttpsError('not-found', 'The rider account could not be found.');
        }
        const profile = profileSnapshot.data();
        if (decision === 'verify') {
            const documents = profile.kycDocuments || {};
            const permitExpiry = documents.permit?.expiry || '';
            const permitIsCurrent = /^\d{4}-\d{2}-\d{2}$/.test(permitExpiry) &&
                Date.parse(`${permitExpiry}T23:59:59Z`) >= Date.now();
            if (!documents.nin?.storagePath || !documents.permit?.storagePath || !permitIsCurrent) {
                throw new HttpsError('failed-precondition', 'A National ID and a current Class A permit must be on file before verification.');
            }
        }
        const verificationStatus = decision === 'verify' ? 'verified' : 'rejected';
        transaction.update(profileRef, {
            verificationStatus,
            dispatchEligible: decision === 'verify',
            verificationReviewedByUid: request.auth.uid,
            verificationReviewedByName: administrator.displayName || '',
            verificationReviewedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        return { verificationStatus, riderName: staffSnapshot.data().displayName || 'Rider' };
    });
    await sendOperationalNotification(
        riderUid,
        'rider-verification',
        outcome.verificationStatus === 'verified' ? 'Rider account verified' : 'Rider verification update',
        outcome.verificationStatus === 'verified'
            ? 'Your required documents are verified and you can now receive deliveries.'
            : 'Your rider documents need attention. Contact Admin for the review details.',
        ''
    );
    return { riderUid, verificationStatus: outcome.verificationStatus };
});

export const setRiderAvailability = onCall({ region, maxInstances: 10 }, async request => {
    await requireStaffAccount(request, 'rider');
    const isOnline = request.data?.isOnline;
    const useSavedArea = request.data?.useSavedArea === true;
    if (typeof isOnline !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Rider availability must be true or false.');
    }

    let location = null;
    if (isOnline && !useSavedArea) {
        const { latitude, longitude } = request.data;
        if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
            !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
            throw new HttpsError('invalid-argument', 'Device location is required to go online.');
        }
        location = { latitude, longitude };
    }

    const db = getFirestore();
    const profileRef = db.collection('riderProfiles').doc(request.auth.uid);
    return db.runTransaction(async transaction => {
        const profileSnapshot = await transaction.get(profileRef);
        if (!profileSnapshot.exists) {
            throw new HttpsError('failed-precondition', 'This rider profile has not been activated.');
        }
        const profile = profileSnapshot.data();
        if (profile.verificationStatus !== 'verified' || profile.dispatchEligible !== true ||
            (profile.platformStatus && profile.platformStatus !== 'active')) {
            throw new HttpsError('failed-precondition', 'This rider is not approved for delivery availability.');
        }
        if (!isOnline && profile.activeOrderId) {
            const activeOrderRef = db.collection('orders').doc(profile.activeOrderId);
            const activeOrderSnapshot = await transaction.get(activeOrderRef);
            if (activeOrderSnapshot.exists &&
                ['offered', 'accepted', 'picked-up', 'in-transit'].includes(activeOrderSnapshot.data().status)) {
                throw new HttpsError('failed-precondition', 'Complete or resolve the active delivery before going offline.');
            }
        }
        const savedServiceArea = String(profile.serviceArea || '').trim();
        if (isOnline && useSavedArea && !savedServiceArea) {
            throw new HttpsError('failed-precondition', 'Select a saved service area before going online without GPS.');
        }
        transaction.set(profileRef, {
            availability: isOnline ? 'online' : 'offline',
            ...(isOnline ? { locationMode: location ? 'liveGps' : 'savedArea' } : {}),
            ...(location ? { location, lastLocationAt: FieldValue.serverTimestamp() } : {}),
            updatedAt: FieldValue.serverTimestamp(),
            ...(!isOnline ? { activeOrderId: FieldValue.delete() } : {})
        }, { merge: true });
        return { availability: isOnline ? 'online' : 'offline', locationMode: isOnline ? (location ? 'liveGps' : 'savedArea') : 'offline' };
    });
});

export const updateRiderServiceArea = onCall({ region, maxInstances: 5 }, async request => {
        await requireStaffAccount(request, 'rider');
        const serviceArea = typeof request.data?.serviceArea === 'string'
            ? request.data.serviceArea.trim()
            : '';
        if (!serviceArea || serviceArea.length > 160) {
            throw new HttpsError('invalid-argument', 'Choose a valid saved service area.');
        }
        const db = getFirestore();
        await db.runTransaction(async transaction => {
            const profileRef = db.collection('riderProfiles').doc(request.auth.uid);
            const staffRef = db.collection('staffDirectory').doc(request.auth.uid);
            const [profileSnapshot, staffSnapshot] = await Promise.all([
                transaction.get(profileRef),
                transaction.get(staffRef)
            ]);
            if (!profileSnapshot.exists || !staffSnapshot.exists ||
                staffSnapshot.data().role !== 'rider' || staffSnapshot.data().status !== 'active') {
                throw new HttpsError('failed-precondition', 'This rider profile is not active.');
            }
            transaction.update(profileRef, { serviceArea, updatedAt: FieldValue.serverTimestamp() });
            transaction.update(staffRef, { serviceArea, updatedAt: FieldValue.serverTimestamp() });
        });
        return { serviceArea };
    });

export const updateRiderLocation = onCall({ region, maxInstances: 10 }, async request => {
    await requireStaffAccount(request, 'rider');
    const { latitude, longitude } = request.data || {};
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        throw new HttpsError('invalid-argument', 'A valid device location is required.');
    }

    const profileRef = getFirestore().collection('riderProfiles').doc(request.auth.uid);
    return getFirestore().runTransaction(async transaction => {
        const profileSnapshot = await transaction.get(profileRef);
        if (!profileSnapshot.exists || profileSnapshot.data().availability !== 'online') {
            throw new HttpsError('failed-precondition', 'Go online before sharing your location.');
        }
        const lastUpdate = profileSnapshot.data().lastLocationAt?.toDate?.().getTime() || 0;
        if (Date.now() - lastUpdate < 10000) return { updated: false };
        transaction.update(profileRef, {
            location: { latitude, longitude },
            lastLocationAt: FieldValue.serverTimestamp(),
            locationMode: 'liveGps',
            updatedAt: FieldValue.serverTimestamp()
        });
        return { updated: true };
    });
});

export const getRiderOperationalStatus = onCall({ region, maxInstances: 10 }, async request => {
    await requireStaffAccount(request, 'rider');
    const snapshot = await getFirestore().collection('riderProfiles').doc(request.auth.uid).get();
    if (!snapshot.exists) {
        throw new HttpsError('failed-precondition', 'This rider profile has not been activated.');
    }
    const profile = snapshot.data();
    const lastLocationAt = profile.lastLocationAt?.toDate?.() || null;
    const locationMode = profile.locationMode || (lastLocationAt ? 'liveGps' : 'savedArea');
    const liveLocationFresh = lastLocationAt && Date.now() - lastLocationAt.getTime() <= 120000;
    const online = profile.availability === 'online' &&
        (locationMode === 'savedArea'
            ? Boolean(String(profile.serviceArea || '').trim())
            : liveLocationFresh);
    return {
        availability: online ? 'online' : 'offline',
        locationMode: online ? locationMode : 'offline',
        serviceArea: String(profile.serviceArea || ''),
        lastLocationAt: timestampToIso(profile.lastLocationAt),
        activeOrderId: profile.activeOrderId || ''
    };
});

export const listRiderOperationalOrders = onCall({ region, maxInstances: 10 }, async request => {
    await requireStaffAccount(request, 'rider');
    const snapshot = await getFirestore().collection('orders')
        .where('riderUid', '==', request.auth.uid)
        .orderBy('createdAt', 'desc')
        .limit(50)
        .get();
    return {
        orders: snapshot.docs.map(document => {
            const order = document.data();
            return {
                id: document.id,
                merchantName: order.merchantName || '',
                merchantAddress: order.merchantAddress || '',
                customerName: order.recipientName || '',
                contactPhone: order.contactPhone || '',
                items: Array.isArray(order.items) ? order.items : [],
                deliveryAddress: order.deliveryAddress || '',
                notes: order.notes || '',
                total: order.total,
                currency: order.currency || 'UGX',
                paymentMethod: order.paymentMethod || '',
                status: order.status || '',
                adminForcedAssignment: order.adminForcedAssignment === true,
                riderOfferExpiresAt: timestampToIso(order.riderOfferExpiresAt),
                createdAt: timestampToIso(order.createdAt),
                updatedAt: timestampToIso(order.updatedAt)
            };
        })
    };
});

export const dispatchOrderToRider = onCall({ region, maxInstances: 10 }, async request => {
    const administrator = await requireAdminPermission(request, 'orders');
    const orderId = validateOrderId(request.data?.orderId);
    const riderUid = request.data?.riderUid;
    const allowOffline = request.data?.allowOffline === true;
    if (typeof riderUid !== 'string' || riderUid.length < 1 || riderUid.length > 128) {
        throw new HttpsError('invalid-argument', 'Choose an active rider.');
    }

    const db = getFirestore();
    const orderRef = db.collection('orders').doc(orderId);
    const riderStaffRef = db.collection('staffDirectory').doc(riderUid);
    const riderProfileRef = db.collection('riderProfiles').doc(riderUid);
    const result = await db.runTransaction(async transaction => {
        const [orderSnapshot, riderStaffSnapshot, riderProfileSnapshot] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(riderStaffRef),
            transaction.get(riderProfileRef)
        ]);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This order does not exist.');
        if (!riderStaffSnapshot.exists || riderStaffSnapshot.data().role !== 'rider' ||
            riderStaffSnapshot.data().status !== 'active' || !riderProfileSnapshot.exists) {
            throw new HttpsError('failed-precondition', 'The selected rider account is not active.');
        }

        const order = orderSnapshot.data();
        const now = Date.now();
        const offerExpiresAt = order.riderOfferExpiresAt?.toDate?.().getTime() || 0;
        const expiredOffer = order.status === 'offered' && offerExpiresAt <= now;
        if (order.status !== 'ready' && !expiredOffer && !(allowOffline && order.status === 'offered')) {
            throw new HttpsError('failed-precondition', 'Only ready orders without a live rider offer can be dispatched.');
        }
        const riderProfile = riderProfileSnapshot.data();
        if (riderProfile.dispatchEligible === false) {
            throw new HttpsError('failed-precondition', 'This rider is not approved for dispatch. Complete the required rider verification first.');
        }
        const lastLocationAt = riderProfile.lastLocationAt?.toDate?.().getTime() || 0;
        const locationMode = riderProfile.locationMode || (lastLocationAt ? 'liveGps' : 'savedArea');
        const liveLocationFresh = now - lastLocationAt <= 120000;
        const savedServiceArea = String(riderProfile.serviceArea || riderStaffSnapshot.data().serviceArea || '').trim();
        const savedAreaOnline = locationMode === 'savedArea' && Boolean(savedServiceArea);
        const riderIsOnline = riderProfile.availability === 'online' &&
            (locationMode === 'liveGps' ? liveLocationFresh : savedAreaOnline);
        if (!riderIsOnline && !allowOffline) {
            throw new HttpsError('failed-precondition', 'The selected rider is offline, their location is stale, or their saved area is missing.');
        }
        if (!allowOffline && locationMode === 'savedArea' &&
            !riderServiceAreaCoversOrder(savedServiceArea, order)) {
            throw new HttpsError('failed-precondition', 'The selected rider’s saved service area does not cover this delivery location.');
        }

        let previousRiderProfileRef = null;
        let previousRiderProfile = null;
        if (typeof order.riderUid === 'string' && order.riderUid !== riderUid) {
            previousRiderProfileRef = db.collection('riderProfiles').doc(order.riderUid);
            const previousRiderSnapshot = await transaction.get(previousRiderProfileRef);
            previousRiderProfile = previousRiderSnapshot.data() || null;
        }

        const activeOrderId = riderProfile.activeOrderId;
        if (activeOrderId && activeOrderId !== orderId) {
            const activeOrderRef = db.collection('orders').doc(activeOrderId);
            const activeOrderSnapshot = await transaction.get(activeOrderRef);
            const activeOrder = activeOrderSnapshot.data();
            const staleOffer = activeOrder?.status === 'offered' &&
                (activeOrder.riderOfferExpiresAt?.toDate?.().getTime() || 0) <= now;
            if (activeOrder && ['offered', 'accepted', 'picked-up', 'in-transit'].includes(activeOrder.status) && !staleOffer) {
                throw new HttpsError('failed-precondition', 'The selected rider already has an active delivery.');
            }
            if (staleOffer) {
                transaction.update(activeOrderRef, {
                    status: 'ready',
                    ...getOrderQueueFields('ready'),
                    riderUid: null,
                    riderOfferExpiresAt: FieldValue.delete(),
                    statusHistory: appendOrderStatusHistory(activeOrder, 'ready', request.auth.uid, 'admin', 'Rider offer expired.'),
                    updatedAt: FieldValue.serverTimestamp()
                });
            }
        }

        if (previousRiderProfileRef && previousRiderProfile?.activeOrderId === orderId) {
            transaction.update(previousRiderProfileRef, {
                activeOrderId: FieldValue.delete(),
                updatedAt: FieldValue.serverTimestamp()
            });
        }
        transaction.update(riderProfileRef, {
            activeOrderId: orderId,
            updatedAt: FieldValue.serverTimestamp()
        });
        transaction.update(orderRef, {
            status: 'offered',
            ...getOrderQueueFields('offered'),
            riderUid,
            ...(riderIsOnline
                ? { riderOfferExpiresAt: new Date(now + 5 * 60 * 1000), adminForcedAssignment: false }
                : { riderOfferExpiresAt: FieldValue.delete(), adminForcedAssignment: true }),
            statusHistory: appendOrderStatusHistory(order, 'offered', request.auth.uid, 'admin'),
            updatedAt: FieldValue.serverTimestamp()
        });
        updateOrderStatusAggregate(transaction, db, order, 'offered');
        appendOrderActionLog(transaction, orderRef, {
            action: riderIsOnline ? 'rider_offer_sent' : 'rider_force_assigned_offline',
            actorUid: request.auth.uid,
            actorRole: 'admin',
            actorName: administrator.displayName,
            fromStatus: order.status,
            toStatus: 'offered',
            ...(!riderIsOnline ? { reason: 'Assigned by an administrator to a standby rider.' } : {})
        });
        return { orderId, riderUid, status: 'offered', merchantOwnerUid: order.merchantOwnerUid, awaitingRiderResponse: true };
    });
    logger.info('Admin dispatched an order to a rider.', {
        orderId,
        riderUid,
        administratorUid: request.auth.uid
    });
    await Promise.all([
        sendOperationalNotification(
            riderUid,
            'rider-delivery-offer',
            'New delivery offer',
            `Order ${orderId} is ready for your response.`,
            orderId
        ),
        sendOperationalNotification(
            result.merchantOwnerUid,
            'merchant-order-update',
            'Rider offer sent',
            `Order ${orderId} is waiting for rider response.`,
            orderId
        ),
        sendAdminQueueNotifications(
            'Rider offer sent',
            `Order ${orderId} entered the rider offer queue.`,
            orderId
        )
    ]);
    return result;
});

export const respondToRiderOffer = onCall({ region, maxInstances: 10 }, async request => {
    const riderStaff = await requireStaffAccount(request, 'rider');
    const orderId = validateOrderId(request.data?.orderId);
    const action = request.data?.action;
    const reason = typeof request.data?.reason === 'string' ? request.data.reason.trim() : '';
    if (!['accept', 'decline'].includes(action) || reason.length > 300) {
        throw new HttpsError('invalid-argument', 'Choose accept or decline and provide a valid optional reason.');
    }
    if (action === 'decline' && reason.length < 3) {
        throw new HttpsError('invalid-argument', 'Provide a short reason when declining a delivery.');
    }

    const db = getFirestore();
    const orderRef = db.collection('orders').doc(orderId);
    const profileRef = db.collection('riderProfiles').doc(request.auth.uid);
    const outcome = await db.runTransaction(async transaction => {
        const [orderSnapshot, profileSnapshot] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(profileRef)
        ]);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This delivery offer no longer exists.');
        const order = orderSnapshot.data();
        const profile = profileSnapshot.data() || {};
        if (order.riderUid !== request.auth.uid || order.status !== 'offered' ||
            profile.activeOrderId !== orderId) {
            throw new HttpsError('failed-precondition', 'This offer is no longer assigned to your rider account.');
        }

        const expiresAt = order.riderOfferExpiresAt?.toDate?.().getTime() || 0;
        if (!order.adminForcedAssignment && expiresAt <= Date.now()) {
            transaction.update(orderRef, {
                status: 'ready',
                ...getOrderQueueFields('ready'),
                riderUid: null,
                riderOfferExpiresAt: FieldValue.delete(),
                statusHistory: appendOrderStatusHistory(order, 'ready', request.auth.uid, 'rider', 'Offer expired.'),
                updatedAt: FieldValue.serverTimestamp()
            });
            updateOrderStatusAggregate(transaction, db, order, 'ready');
            transaction.update(profileRef, {
                activeOrderId: FieldValue.delete(),
                updatedAt: FieldValue.serverTimestamp()
            });
            appendOrderActionLog(transaction, orderRef, {
                action: 'rider_offer_expired',
                actorUid: request.auth.uid,
                actorRole: 'rider',
                actorName: riderStaff.displayName,
                fromStatus: order.status,
                toStatus: 'ready'
            });
            return { orderId, status: 'expired', customerUid: order.customerUid, merchantOwnerUid: order.merchantOwnerUid };
        }

        const nextStatus = action === 'accept' ? 'accepted' : 'ready';
        if (!canTransitionOrderStatus('rider', 'offered', nextStatus)) {
            throw new HttpsError('failed-precondition', 'This offer cannot be updated.');
        }
        transaction.update(orderRef, {
            status: nextStatus,
            ...getOrderQueueFields(nextStatus),
            ...(action === 'decline' ? { riderUid: null, riderDeclineReason: reason } : {}),
            riderOfferExpiresAt: FieldValue.delete(),
            adminForcedAssignment: false,
            statusHistory: appendOrderStatusHistory(order, nextStatus, request.auth.uid, 'rider', reason),
            updatedAt: FieldValue.serverTimestamp()
        });
        updateOrderStatusAggregate(transaction, db, order, nextStatus);
        appendOrderActionLog(transaction, orderRef, {
            action: action === 'accept' ? 'rider_offer_accepted' : 'rider_offer_declined',
            actorUid: request.auth.uid,
            actorRole: 'rider',
            actorName: riderStaff.displayName,
            fromStatus: order.status,
            toStatus: nextStatus,
            reason
        });
        if (action === 'decline') {
            transaction.update(profileRef, {
                activeOrderId: FieldValue.delete(),
                updatedAt: FieldValue.serverTimestamp()
            });
        }
        return { orderId, status: nextStatus, customerUid: order.customerUid, merchantOwnerUid: order.merchantOwnerUid };
    });
    if (outcome.status === 'accepted') {
        await Promise.all([
            sendOperationalNotification(
                outcome.customerUid,
                'customer-rider-assigned',
                'A rider accepted your order',
                `A rider is now assigned to order ${orderId}.`,
                orderId
            ),
            sendOperationalNotification(
                outcome.merchantOwnerUid,
                'merchant-order-update',
                'Rider accepted order',
                `Order ${orderId} moved to the rider task queue.`,
                orderId
            ),
            sendAdminQueueNotifications(
                'Rider accepted order',
                `Order ${orderId} moved to rider task queue.`,
                orderId
            )
        ]);
    } else if (outcome.status === 'ready') {
        await Promise.all([
            sendOperationalNotification(
                outcome.customerUid,
                'customer-order-status',
                'Rider offer declined',
                `A rider declined order ${orderId}. The order is waiting for another rider.`,
                orderId
            ),
            sendOperationalNotification(
                outcome.merchantOwnerUid,
                'merchant-order-update',
                'Rider declined order',
                `Order ${orderId} returned to rider offer queue.`,
                orderId
            ),
            sendAdminQueueNotifications(
                'Rider declined order',
                `Order ${orderId} returned to rider offer queue.`,
                orderId
            )
        ]);
    } else if (outcome.status === 'expired') {
        await Promise.all([
            sendOperationalNotification(
                outcome.customerUid,
                'customer-order-status',
                'Rider offer expired',
                `Order ${orderId} is waiting for another rider.`,
                orderId
            ),
            sendOperationalNotification(
                outcome.merchantOwnerUid,
                'merchant-order-update',
                'Rider offer expired',
                `Order ${orderId} returned to rider offer queue.`,
                orderId
            ),
            sendAdminQueueNotifications(
                'Rider offer expired',
                `Order ${orderId} returned to rider offer queue.`,
                orderId
            )
        ]);
    }
    return { orderId, status: outcome.status };
});

export const updateRiderOrderStatus = onCall({ region, maxInstances: 10 }, async request => {
    const riderStaff = await requireStaffAccount(request, 'rider');
    const orderId = validateOrderId(request.data?.orderId);
    const nextStatus = request.data?.status;
    const requestId = request.data?.requestId;
    const cashAmount = request.data?.cashAmount;
    if (!['arrived', 'picked-up', 'in-transit', 'delivered'].includes(nextStatus) ||
        typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        throw new HttpsError('invalid-argument', 'Choose a valid delivery status.');
    }
    if (cashAmount !== undefined &&
        (!Number.isSafeInteger(cashAmount) || cashAmount < 0 || cashAmount > 100000000)) {
        throw new HttpsError('invalid-argument', 'The cash amount must be a valid whole UGX amount.');
    }

    const db = getFirestore();
    const orderRef = db.collection('orders').doc(orderId);
    const profileRef = db.collection('riderProfiles').doc(request.auth.uid);
    const actionLogRef = orderRef.collection('actionLogs').doc(requestId);
    const outcome = await db.runTransaction(async transaction => {
        const [orderSnapshot, profileSnapshot, actionLogSnapshot] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(profileRef),
            transaction.get(actionLogRef)
        ]);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This delivery no longer exists.');
        const order = orderSnapshot.data();
        if (actionLogSnapshot.exists) {
            const previousAction = actionLogSnapshot.data();
            if (previousAction.actorUid !== request.auth.uid || previousAction.action !== nextStatus) {
                throw new HttpsError('already-exists', 'This offline update ID was already used for another action.');
            }
            return {
                orderId,
                status: previousAction.toStatus,
                customerUid: order.customerUid,
                repeated: true
            };
        }
        const profile = profileSnapshot.data() || {};
        if (order.riderUid !== request.auth.uid || profile.activeOrderId !== orderId) {
            throw new HttpsError('permission-denied', 'This delivery is not assigned to your rider account.');
        }
        const lastLocationAt = profile.lastLocationAt?.toDate?.().getTime() || 0;
        const locationMode = profile.locationMode || (lastLocationAt ? 'liveGps' : 'savedArea');
        if (locationMode !== 'liveGps' || Date.now() - lastLocationAt > 120000) {
            throw new HttpsError('failed-precondition', 'Live GPS is required to update an active delivery.');
        }
        const isCashOnDelivery = order.paymentMethod === 'cash_on_delivery';
        if (nextStatus === 'delivered' && isCashOnDelivery &&
            (!Number.isSafeInteger(cashAmount) || cashAmount !== order.total)) {
            throw new HttpsError('invalid-argument', 'Confirm collection of the full UGX cash-on-delivery amount before completing this delivery.');
        }
        if (cashAmount !== undefined && (nextStatus !== 'delivered' || !isCashOnDelivery)) {
            throw new HttpsError('failed-precondition', 'Cash can only be logged when a cash-on-delivery order is delivered.');
        }
        if (!canTransitionOrderStatus('rider', order.status, nextStatus)) {
            throw new HttpsError('failed-precondition', `A delivery cannot move from ${order.status} to ${nextStatus}.`);
        }

        transaction.update(orderRef, {
            status: nextStatus,
            ...getOrderQueueFields(nextStatus),
            ...(nextStatus === 'delivered' && isCashOnDelivery
                ? { codCashCollected: true, codCashCollectedAt: FieldValue.serverTimestamp() }
                : {}),
            statusHistory: appendOrderStatusHistory(order, nextStatus, request.auth.uid, 'rider'),
            updatedAt: FieldValue.serverTimestamp()
        });
        updateOrderStatusAggregate(transaction, db, order, nextStatus);
        appendOrderActionLog(transaction, orderRef, {
            action: nextStatus,
            actorUid: request.auth.uid,
            actorRole: 'rider',
            actorName: riderStaff.displayName,
            fromStatus: order.status,
            toStatus: nextStatus,
            ...(nextStatus === 'delivered' && isCashOnDelivery ? { cashAmount } : {}),
            logId: requestId
        });
        if (nextStatus === 'delivered') {
            transaction.update(profileRef, {
                activeOrderId: FieldValue.delete(),
                updatedAt: FieldValue.serverTimestamp()
            });
        }
        return { orderId, status: nextStatus, customerUid: order.customerUid, merchantOwnerUid: order.merchantOwnerUid, repeated: false };
    });
    if (!outcome.repeated) {
        await Promise.all([
            sendOperationalNotification(
                outcome.customerUid,
                'customer-delivery-status',
                'Delivery update',
                `Order ${orderId} is now ${outcome.status.replace('-', ' ')}.`,
                orderId
            ),
            sendOperationalNotification(
                outcome.merchantOwnerUid,
                'merchant-order-update',
                'Rider delivery update',
                `Order ${orderId} moved to ${outcome.status.replace('-', ' ')}.`,
                orderId
            ),
            sendAdminQueueNotifications(
                'Rider queue update',
                `Order ${orderId} moved to ${outcome.status.replace('-', ' ')}.`,
                orderId
            )
        ]);
    }
    return { orderId, status: outcome.status };
});

export const reportRiderIncident = onCall({ region, maxInstances: 10 }, async request => {
    const rider = await requireStaffAccount(request, 'rider');
    const data = request.data;
    const issue = data?.issue;
    const details = typeof data?.details === 'string' ? data.details.trim() : '';
    const orderId = typeof data?.orderId === 'string' ? data.orderId.trim() : '';
    if (!['customer-unreachable', 'bike-issue', 'store-delay', 'sos'].includes(issue) ||
        details.length < 3 || details.length > 1000) {
        throw new HttpsError('invalid-argument', 'Choose an incident type and enter details between 3 and 1,000 characters.');
    }
    if (orderId && !/^[A-Za-z0-9_-]{1,120}$/.test(orderId)) {
        throw new HttpsError('invalid-argument', 'The delivery ID is invalid.');
    }

    const db = getFirestore();
    const incidentRef = db.collection('riderIncidents').doc();
    await incidentRef.create({
        riderUid: request.auth.uid,
        riderName: String(rider.displayName || 'Rider').slice(0, 100),
        issue,
        details,
        ...(orderId ? { orderId } : {}),
        status: 'open',
        createdAt: FieldValue.serverTimestamp()
    });

    const administrators = await db.collection('staffDirectory')
        .where('role', '==', 'admin')
        .where('status', '==', 'active')
        .limit(50)
        .get();
    await Promise.all(administrators.docs.map(administrator =>
        sendOperationalNotification(
            administrator.id,
            'rider-incident',
            issue === 'sos' ? 'Rider SOS' : 'Rider incident reported',
            `${rider.displayName || 'A rider'} reported ${issue.replace(/-/g, ' ')}${orderId ? ` for order ${orderId}` : ''}.`,
            orderId || incidentRef.id
        )
    ));
    return { incidentId: incidentRef.id, status: 'open' };
});

export const saveAdminPromotion = onCall({ region, maxInstances: 10 }, async request => {
    const administrator = await requireAdminPermission(request, 'promotions');
    const data = request.data || {};
    const requestId = data.requestId;
    const type = data.type;
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const message = typeof data.message === 'string' ? data.message.trim() : '';
    const imageUrl = typeof data.imageUrl === 'string' ? data.imageUrl.trim() : '';
    const link = typeof data.link === 'string' ? data.link.trim() : '';
    const expiry = typeof data.expiry === 'string' ? data.expiry : '';
    const discount = data.discount === undefined || data.discount === '' ? 0 : Number(data.discount);
    if (typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        !['discount', 'banner', 'push'].includes(type) ||
        !name || name.length > 120 || message.length > 1000 ||
        (type === 'discount' && (!Number.isInteger(discount) || discount < 1 || discount > 100)) ||
        (type === 'banner' && (!imageUrl || imageUrl.length > 2000 || !/^https:\/\//i.test(imageUrl))) ||
        (link && (link.length > 2000 || !/^https:\/\//i.test(link))) ||
        (expiry && (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Number.isNaN(Date.parse(`${expiry}T00:00:00Z`)))) ||
        (type === 'push' && !message)) {
        throw new HttpsError('invalid-argument', 'Enter valid campaign details, including an HTTPS image for banners and a 1–100% discount for promo codes.');
    }
    const db = getFirestore();
    const promotionRef = db.collection('adminPromotions').doc(`${request.auth.uid}_${requestId}`);
    const payload = { type, name, message, imageUrl, link, expiry, discount: type === 'discount' ? discount : 0 };
    const payloadHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const result = await db.runTransaction(async transaction => {
        const existing = await transaction.get(promotionRef);
        if (existing.exists) {
            if (existing.data().payloadHash !== payloadHash) {
                throw new HttpsError('already-exists', 'This campaign request ID was already used.');
            }
            return { id: promotionRef.id, repeated: true, notificationStatus: existing.data().notificationStatus || 'not-applicable' };
        }
        transaction.create(promotionRef, {
            ...payload,
            status: type === 'push' ? 'sending' : 'recorded',
            notificationStatus: type === 'push' ? 'pending' : 'not-applicable',
            createdByUid: request.auth.uid,
            createdByName: administrator.displayName || '',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            payloadHash
        });
        return { id: promotionRef.id, repeated: false, notificationStatus: type === 'push' ? 'pending' : 'not-applicable' };
    });
    if (type === 'push' && !result.repeated) {
        try {
            await getMessaging().send({
                topic: marketingTopic,
                notification: { title: name, body: message },
                data: { url: link || '/#home', campaignId: result.id }
            });
            await promotionRef.update({
                status: 'sent',
                notificationStatus: 'sent',
                sentAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });
            result.notificationStatus = 'sent';
        } catch (error) {
            logger.error('Unable to send the marketing push campaign.', { campaignId: result.id, error });
            await promotionRef.update({
                status: 'send_failed',
                notificationStatus: 'failed',
                notificationError: String(error.message || 'Push delivery failed').slice(0, 300),
                updatedAt: FieldValue.serverTimestamp()
            });
            result.notificationStatus = 'failed';
        }
    }
    return result;
});

export const listAdminPromotions = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'promotions');
    const snapshot = await getFirestore().collection('adminPromotions')
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get();
    return {
        promotions: snapshot.docs.map(document => {
            const { payloadHash, ...record } = document.data();
            return {
                id: document.id,
                ...record,
                createdAt: timestampToIso(record.createdAt),
                updatedAt: timestampToIso(record.updatedAt),
                sentAt: timestampToIso(record.sentAt)
            };
        })
    };
});

export const saveMerchantSpecialHours = onCall({ region, maxInstances: 10 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    const data = request.data || {};
    const date = data.date;
    const open = typeof data.open === 'string' ? data.open : '';
    const close = typeof data.close === 'string' ? data.close : '';
    const note = typeof data.note === 'string' ? data.note.trim() : '';
    const closed = data.closed === true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') ||
        Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ||
        (!closed && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(open) ||
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(close) || open >= close)) ||
        (closed && (open || close)) || note.length > 300) {
        throw new HttpsError('invalid-argument', 'Choose a valid date and either closed for the holiday or an opening and closing time.');
    }
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const reference = getFirestore().collection('merchants').doc(staff.merchantId)
        .collection('specialHours').doc(date);
    await reference.set({
        date, open: closed ? '' : open, close: closed ? '' : close, closed, note,
        updatedByUid: request.auth.uid,
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    return { id: date, date, open: closed ? '' : open, close: closed ? '' : close, closed, note };
});

export const listMerchantSpecialHours = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const snapshot = await getFirestore().collection('merchants').doc(staff.merchantId)
        .collection('specialHours').orderBy('date', 'asc').limit(100).get();
    return {
        hours: snapshot.docs.map(document => ({
            id: document.id,
            ...document.data(),
            updatedAt: timestampToIso(document.data().updatedAt)
        }))
    };
});

export const saveMerchantOffer = onCall({ region, maxInstances: 10 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    const data = request.data || {};
    const requestId = data.requestId;
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const details = typeof data.details === 'string' ? data.details.trim() : '';
    const discount = Number(data.discount);
    const minimumSpend = data.minimumSpend === undefined || data.minimumSpend === '' ? 0 : Number(data.minimumSpend);
    if (typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        !name || name.length > 120 || !Number.isInteger(discount) || discount < 1 || discount > 100 ||
        !Number.isSafeInteger(minimumSpend) || minimumSpend < 0 || minimumSpend > 100000000 ||
        details.length < 3 || details.length > 1000) {
        throw new HttpsError('invalid-argument', 'Enter a title, whole-number discount, valid minimum spend, and offer details.');
    }
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const offerRef = getFirestore().collection('merchants').doc(staff.merchantId)
        .collection('storeOffers').doc(requestId);
    const payloadHash = createHash('sha256').update(JSON.stringify({ name, details, discount, minimumSpend })).digest('hex');
    const record = {
        name, details, discount, minimumSpend, status: 'recorded',
        merchantId: staff.merchantId,
        createdByUid: request.auth.uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        payloadHash
    };
    const result = await getFirestore().runTransaction(async transaction => {
        const existing = await transaction.get(offerRef);
        if (existing.exists) {
            if (existing.data().payloadHash !== payloadHash) {
                throw new HttpsError('already-exists', 'This offer request ID was already used.');
            }
            return { id: requestId, repeated: true };
        }
        transaction.create(offerRef, record);
        return { id: requestId, repeated: false };
    });
    await writeAdminAudit(getFirestore(), request, 'manual_payout_recorded', requestId, {
        recipient, amount, method, reference
    });
    return result;
});

export const listMerchantOffers = onCall({ region, maxInstances: 5 }, async request => {
    const staff = await requireStaffAccount(request, 'merchant');
    if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
        throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
    }
    const snapshot = await getFirestore().collection('merchants').doc(staff.merchantId)
        .collection('storeOffers').orderBy('createdAt', 'desc').limit(100).get();
    return {
        offers: snapshot.docs.map(document => {
            const { payloadHash, ...record } = document.data();
            return {
                id: document.id,
                ...record,
                createdAt: timestampToIso(record.createdAt),
                updatedAt: timestampToIso(record.updatedAt)
            };
        })
    };
});

export const createStaffPayoutRequest = onCall({ region, maxInstances: 10 }, async request => {
    const role = request.auth?.token?.role;
    if (!['merchant', 'rider'].includes(role)) {
        throw new HttpsError('permission-denied', 'Only merchant and rider accounts can request a payout.');
    }
    const staff = await requireStaffAccount(request, role);
    const data = request.data || {};
    const requestId = data.requestId;
    const requestType = data.requestType;
    const amount = data.amount;
    const method = data.method;
    const account = typeof data.account === 'string' ? data.account.trim() : '';
    const accountName = typeof data.accountName === 'string' ? data.accountName.trim() : '';
    const orderId = typeof data.orderId === 'string' ? data.orderId.trim() : '';
    const transactionId = typeof data.transactionId === 'string' ? data.transactionId.trim() : '';
    const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
    const isCodSettlement = role === 'rider' && requestType === 'cod-settlement';
    const isWithdrawal = requestType === 'withdrawal';
    const isMerchantPayout = role === 'merchant' && requestType === 'payout';

    if (typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        !(isCodSettlement || isWithdrawal || isMerchantPayout) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        !['momo', 'bank'].includes(method) ||
        (isCodSettlement && (!/^[A-Za-z0-9_-]{1,120}$/.test(orderId) || transactionId.length < 3 || transactionId.length > 120 || method !== 'momo')) ||
        (isWithdrawal && (role !== 'rider' ||
            (method === 'momo' && (!phone || phone.length > 30)) ||
            (method === 'bank' && (!account || account.length > 120 || !accountName || accountName.length > 120)))) ||
        (isMerchantPayout && (!account || account.length > 120 || !accountName || accountName.length > 120))) {
        throw new HttpsError('invalid-argument', 'Enter valid payout details and a whole UGX amount.');
    }

    const db = getFirestore();
    const payoutRef = db.collection('staffPayoutRequests').doc(`${request.auth.uid}_${requestId}`);
    const codSettlementRef = isCodSettlement
        ? db.collection('riderCodSettlements').doc(orderId)
        : null;
    const orderRef = isCodSettlement ? db.collection('orders').doc(orderId) : null;
    const payloadHash = createHash('sha256').update(JSON.stringify({
        role, requestType, amount, method, account, accountName, orderId, transactionId, phone
    })).digest('hex');

    const result = await db.runTransaction(async transaction => {
        const requestSnapshot = await transaction.get(payoutRef);
        if (requestSnapshot.exists) {
            if (requestSnapshot.data().payloadHash !== payloadHash) {
                throw new HttpsError('already-exists', 'This payout request ID was already used.');
            }
            return { requestId: payoutRef.id, repeated: true };
        }
        let orderSnapshot;
        let settlementSnapshot;
        if (isCodSettlement) {
            [orderSnapshot, settlementSnapshot] = await Promise.all([
                transaction.get(orderRef),
                transaction.get(codSettlementRef)
            ]);
            if (settlementSnapshot.exists) {
                throw new HttpsError('already-exists', 'This COD order already has a settlement request.');
            }
            if (!orderSnapshot.exists) throw new HttpsError('not-found', 'The COD order could not be found.');
            const order = orderSnapshot.data();
            if (order.riderUid !== request.auth.uid || order.status !== 'delivered' ||
                order.paymentMethod !== 'cash_on_delivery' || order.codCashCollected !== true ||
                order.total !== amount) {
                throw new HttpsError('failed-precondition', 'Only the full collected COD amount for your delivered order can be settled.');
            }
        }
        if (isMerchantPayout) {
            if (typeof staff.merchantId !== 'string' || !staff.merchantId) {
                throw new HttpsError('failed-precondition', 'This merchant account is not linked to a business.');
            }
            const privateSnapshot = await transaction.get(db.collection('merchantPrivate').doc(staff.merchantId));
            if (!privateSnapshot.exists || privateSnapshot.data().ownerUid !== request.auth.uid) {
                throw new HttpsError('permission-denied', 'This merchant account is not authorized for payouts.');
            }
        }
        const record = {
            requestId: payoutRef.id,
            actorUid: request.auth.uid,
            role,
            requestType,
            amount,
            currency: 'UGX',
            method,
            ...(role === 'merchant' ? { merchantId: staff.merchantId } : {}),
            ...(account ? { account } : {}),
            ...(accountName ? { accountName } : {}),
            ...(phone ? { phone } : {}),
            ...(orderId ? { orderId } : {}),
            ...(transactionId ? { transactionId } : {}),
            status: 'pending_admin_review',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            payloadHash
        };
        transaction.create(payoutRef, record);
        if (codSettlementRef) {
            transaction.create(codSettlementRef, {
                requestId: payoutRef.id,
                riderUid: request.auth.uid,
                orderId,
                amount,
                transactionId,
                status: 'pending_admin_review',
                createdAt: FieldValue.serverTimestamp()
            });
        }
        return { requestId: payoutRef.id, repeated: false };
    });
    if (!result.repeated) {
        const administrators = await db.collection('staffDirectory')
            .where('role', '==', 'admin')
            .where('status', '==', 'active')
            .limit(50)
            .get();
        await Promise.all(administrators.docs.map(administrator =>
            sendOperationalNotification(
                administrator.id,
                'staff-payout-request',
                'Payout request needs review',
                `${role === 'merchant' ? 'A merchant' : 'A rider'} submitted a ${requestType.replace(/-/g, ' ')} request for UGX ${amount.toLocaleString('en-UG')}.`,
                result.requestId
            )
        ));
    }
    return result;
});

export const listAdminStaffPayoutRequests = onCall({ region, maxInstances: 5 }, async request => {
    await requireAdminPermission(request, 'payouts');
    const db = getFirestore();
    const [requestsSnapshot, recordsSnapshot] = await Promise.all([
        db.collection('staffPayoutRequests').orderBy('createdAt', 'desc').limit(100).get(),
        db.collection('manualPayoutRecords').orderBy('createdAt', 'desc').limit(100).get()
    ]);
    const requests = [
        ...requestsSnapshot.docs.map(document => ({
            id: document.id,
            ...document.data(),
            createdAt: timestampToIso(document.data().createdAt),
            updatedAt: timestampToIso(document.data().updatedAt)
        })),
        ...recordsSnapshot.docs.map(document => ({
            id: document.id,
            ...document.data(),
            requestType: 'manual-payment',
            status: 'recorded',
            createdAt: timestampToIso(document.data().createdAt),
            updatedAt: timestampToIso(document.data().updatedAt)
        }))
    ].sort((first, second) => Date.parse(second.createdAt || '') - Date.parse(first.createdAt || ''))
        .slice(0, 100);
    return {
        requests
    };
});

export const recordAdminManualPayout = onCall({ region, maxInstances: 5 }, async request => {
    const administrator = await requireAdminPermission(request, 'payouts');
    const data = request.data || {};
    const requestId = data.requestId;
    const recipient = typeof data.recipient === 'string' ? data.recipient.trim() : '';
    const amount = data.amount;
    const method = data.method;
    const reference = typeof data.reference === 'string' ? data.reference.trim() : '';
    const note = typeof data.note === 'string' ? data.note.trim() : '';
    if (typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) ||
        !recipient || recipient.length > 160 ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000 ||
        !['momo', 'bank'].includes(method) ||
        !reference || reference.length > 120 || note.length > 500) {
        throw new HttpsError('invalid-argument', 'Enter a recipient, whole UGX amount, method, and payment reference.');
    }
    const payloadHash = createHash('sha256').update(JSON.stringify({
        recipient, amount, method, reference, note
    })).digest('hex');
    const record = {
        recipient,
        amount,
        currency: 'UGX',
        method,
        paymentReference: reference,
        note,
        status: 'recorded',
        createdByUid: request.auth.uid,
        createdByName: administrator.displayName || '',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        payloadHash
    };
    const payoutRef = getFirestore().collection('manualPayoutRecords').doc(`${request.auth.uid}_${requestId}`);
    const result = await getFirestore().runTransaction(async transaction => {
        const existing = await transaction.get(payoutRef);
        if (existing.exists) {
            if (existing.data().payloadHash !== payloadHash) {
                throw new HttpsError('already-exists', 'This payout record request ID was already used.');
            }
            return { id: payoutRef.id, status: record.status, repeated: true };
        }
        transaction.create(payoutRef, record);
        return { id: payoutRef.id, status: record.status, repeated: false };
    });
    await writeAdminAudit(getFirestore(), request, 'payout_request_reviewed', requestId, {
        decision,
        reason: typeof request.data?.reason === 'string' ? request.data.reason : ''
    });
    return result;
});

export const reviewStaffPayoutRequest = onCall({ region, maxInstances: 10 }, async request => {
    const administrator = await requireAdminPermission(request, 'payouts');
    const requestId = request.data?.requestId;
    const decision = request.data?.decision;
    const reference = typeof request.data?.reference === 'string' ? request.data.reference.trim() : '';
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(requestId) ||
        !['paid', 'rejected'].includes(decision) ||
        (decision === 'paid' && (!reference || reference.length > 120))) {
        throw new HttpsError('invalid-argument', 'Provide a payout request and a payment reference when marking it paid.');
    }
    const payoutRef = getFirestore().collection('staffPayoutRequests').doc(requestId);
    await getFirestore().runTransaction(async transaction => {
        const snapshot = await transaction.get(payoutRef);
        if (!snapshot.exists) throw new HttpsError('not-found', 'The payout request could not be found.');
        const payout = snapshot.data();
        if (payout.status !== 'pending_admin_review') {
            if (payout.status === decision && (decision !== 'paid' || payout.paymentReference === reference)) return;
            throw new HttpsError('failed-precondition', 'This payout request has already been reviewed.');
        }
        transaction.update(payoutRef, {
            status: decision,
            ...(decision === 'paid' ? { paymentReference: reference } : {}),
            reviewedByUid: request.auth.uid,
            reviewedByName: administrator.displayName || '',
            reviewedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });
        if (payout.requestType === 'cod-settlement' && payout.orderId) {
            transaction.update(getFirestore().collection('riderCodSettlements').doc(payout.orderId), {
                status: decision,
                reviewedByUid: request.auth.uid,
                reviewedAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });
        }
    });
    return { requestId, status: decision };
});

export const expireRiderOffers = onSchedule({
    region: schedulerRegion,
    schedule: 'every 1 minutes',
    timeZone: 'Africa/Kampala',
    retryCount: 0,
    maxInstances: 1
}, async () => {
    const db = getFirestore();
    const expiredOffers = await db.collection('orders')
        .where('status', '==', 'offered')
        .where('riderOfferExpiresAt', '<=', new Date())
        .limit(100)
        .get();
    let expiredCount = 0;
    for (const offerDocument of expiredOffers.docs) {
        try {
            const didExpire = await db.runTransaction(async transaction => {
                const orderSnapshot = await transaction.get(offerDocument.ref);
                if (!orderSnapshot.exists) return false;
                const order = orderSnapshot.data();
                if (order.status !== 'offered' ||
                    (order.riderOfferExpiresAt?.toDate?.().getTime() || 0) > Date.now()) return false;

                const riderUid = typeof order.riderUid === 'string' ? order.riderUid : '';
                const riderProfileRef = riderUid ? db.collection('riderProfiles').doc(riderUid) : null;
                const riderProfileSnapshot = riderProfileRef
                    ? await transaction.get(riderProfileRef)
                    : null;
                transaction.update(offerDocument.ref, {
                    status: 'ready',
                    ...getOrderQueueFields('ready'),
                    riderUid: null,
                    riderOfferExpiresAt: FieldValue.delete(),
                    statusHistory: appendOrderStatusHistory(order, 'ready', 'system', 'system', 'Rider offer expired.'),
                    updatedAt: FieldValue.serverTimestamp()
                });

                if (riderProfileRef && riderProfileSnapshot?.data()?.activeOrderId === offerDocument.id) {
                    transaction.update(riderProfileRef, {
                        activeOrderId: FieldValue.delete(),
                        updatedAt: FieldValue.serverTimestamp()
                    });
                }
                return true;
            });
            if (didExpire) {
                expiredCount += 1;
                await Promise.all([
                    sendOperationalNotification(
                        offerDocument.data().customerUid,
                        'customer-order-status',
                        'Rider offer expired',
                        `Order ${offerDocument.id} is waiting for another rider.`,
                        offerDocument.id
                    ),
                    sendOperationalNotification(
                        offerDocument.data().merchantOwnerUid,
                        'merchant-order-update',
                        'Rider offer expired',
                        `Order ${offerDocument.id} returned to rider offer queue.`,
                        offerDocument.id
                    ),
                    sendAdminQueueNotifications(
                        'Rider offer expired',
                        `Order ${offerDocument.id} returned to rider offer queue.`,
                        offerDocument.id
                    )
                ]);
            }
        } catch (error) {
            logger.error('Failed to expire a rider offer.', {
                orderId: offerDocument.id,
                error
            });
        }
    }
    if (expiredCount) logger.info('Expired rider offers.', { expiredCount });
});

export const reconcileDailyAnalytics = onSchedule({
    region: schedulerRegion,
    schedule: '55 20 * * *',
    timeZone: 'Africa/Kampala',
    timeoutSeconds: 540,
    memory: '512MiB'
}, async () => {
    const db = getFirestore();
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const kampalaYesterday = getKampalaDateKey(yesterday);
    const start = new Date(`${kampalaYesterday}T00:00:00+03:00`);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const [orderSnapshot, eventSnapshot, payoutSnapshot] = await Promise.all([
        db.collection('orders').where('createdAt', '>=', start).where('createdAt', '<', end).get(),
        db.collection('analyticsEvents').where('createdAt', '>=', start).where('createdAt', '<', end).get(),
        db.collection('staffPayoutRequests').where('createdAt', '>=', start).where('createdAt', '<', end).get()
    ]);
    const statusCounts = {};
    const conversionCounts = {};
    let ordersCreated = 0;
    let deliveredOrders = 0;
    let deliveredRevenue = 0;
    let cancelledOrders = 0;
    let codCollected = 0;
    let merchantAcceptanceSum = 0;
    let merchantAcceptanceCount = 0;
    let riderResponseSum = 0;
    let riderResponseCount = 0;
    let deliveryTimeSum = 0;
    let deliveryTimeCount = 0;
    let riderOffersSent = 0;
    let riderOffersAccepted = 0;
    for (const document of orderSnapshot.docs) {
        const order = document.data();
        ordersCreated += 1;
        const status = String(order.status || 'new');
        statusCounts[status] = (statusCounts[status] || 0) + 1;
        if (status === 'delivered') {
            deliveredOrders += 1;
            deliveredRevenue += Number(order.total) || 0;
            if (order.paymentMethod === 'cash_on_delivery' && order.codCashCollected === true) {
                codCollected += Number(order.total) || 0;
            }
        }
        if (['cancelled', 'incident', 'failed'].includes(status)) cancelledOrders += 1;
        const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
        const newAt = history.find(item => item.status === 'new')?.at;
        const preparingAt = history.find(item => item.status === 'preparing')?.at;
        const offeredAt = history.find(item => item.status === 'offered')?.at;
        const acceptedAt = history.find(item => item.status === 'accepted')?.at;
        const deliveredAt = history.find(item => item.status === 'delivered')?.at;
        if (newAt && preparingAt) {
            merchantAcceptanceSum += Math.max(0, Date.parse(preparingAt) - Date.parse(newAt));
            merchantAcceptanceCount += 1;
        }
        if (offeredAt && acceptedAt) {
            riderResponseSum += Math.max(0, Date.parse(acceptedAt) - Date.parse(offeredAt));
            riderResponseCount += 1;
        }
        if (acceptedAt && deliveredAt) {
            deliveryTimeSum += Math.max(0, Date.parse(deliveredAt) - Date.parse(acceptedAt));
            deliveryTimeCount += 1;
        }
        if (offeredAt) riderOffersSent += 1;
        if (acceptedAt) riderOffersAccepted += 1;
    }
    for (const document of eventSnapshot.docs) {
        const event = document.data().event;
        conversionCounts[event] = (conversionCounts[event] || 0) + 1;
    }
    const payoutRequests = payoutSnapshot.docs.length;
    const pendingPayoutRequests = payoutSnapshot.docs.filter(document =>
        document.data().status === 'pending_admin_review'
    ).length;
    await db.collection('analyticsDaily').doc(kampalaYesterday).set({
        timezone: 'Africa/Kampala',
        date: kampalaYesterday,
        ordersCreated,
        deliveredOrders,
        deliveredRevenue,
        cancelledOrders,
        codCollected,
        statusCounts,
        conversionCounts,
        merchantAcceptanceMs: merchantAcceptanceCount ? Math.round(merchantAcceptanceSum / merchantAcceptanceCount) : 0,
        merchantAcceptanceCount,
        riderResponseMs: riderResponseCount ? Math.round(riderResponseSum / riderResponseCount) : 0,
        riderResponseCount,
        deliveryTimeMs: deliveryTimeCount ? Math.round(deliveryTimeSum / deliveryTimeCount) : 0,
        deliveryTimeCount,
        riderOffersSent,
        riderOffersAccepted,
        payoutRequests,
        pendingPayoutRequests,
        reconciledAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    logger.info('Reconciled daily analytics.', {
        date: kampalaYesterday,
        ordersCreated,
        events: eventSnapshot.docs.length,
        payouts: payoutRequests
    });
});

export const scheduledPushNotifications = onSchedule({
    region: schedulerRegion,
    schedule: '0 * * * *',
    timeZone: 'Africa/Kampala',
    retryCount: 3,
    maxInstances: 1
}, async () => {
    const messaging = getMessaging();
    try {
        await sendAppUpdateIfVersionChanged(messaging);
    } catch (error) {
        logger.error('Unable to check for an app update notification.', { error });
    }
});
