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
const categoryCollection = 'customerCategories';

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
    await requireStaffAccount(request, 'admin');
    const snapshot = await getFirestore().collection(deliveryLocationCollection).get();
    return { locations: snapshot.docs.map(normalizeDeliveryLocationNodeSnapshot) };
});

export const initializeDeliveryLocationDirectory = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
    return ensureDeliveryLocationDirectorySeeded(getFirestore());
});

export const saveDeliveryLocation = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
    await requireStaffAccount(request, 'admin');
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
    return { id, active };
});

export const deleteDeliveryLocation = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
        image: String(category.image || ''),
        vendorTypes: Array.isArray(category.vendorTypes) ? category.vendorTypes : [],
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
        if (seedSnapshot.exists) return { initialized: false };
        if (!existingCategories.empty) {
            transaction.create(seedRef, {
                initialized: true,
                source: 'existing-cloud-categories',
                initializedAt: FieldValue.serverTimestamp()
            });
            return { initialized: false };
        }
        const categories = buildDefaultCustomerCategories();
        transaction.create(seedRef, {
            initialized: true,
            source: 'legacy-category-migration',
            categoryCount: categories.length,
            initializedAt: FieldValue.serverTimestamp()
        });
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

export const listCustomerCategories = onCall({ region, maxInstances: 5 }, async () => {
    const db = getFirestore();
    await ensureDefaultCategoriesSeeded(db);
    const snapshot = await db.collection(categoryCollection).get();
    const categories = snapshot.docs.map(normalizeCategorySnapshot);
    return { categories: getActiveCustomerCategories(categories) };
});

export const listAdminCategories = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
    const snapshot = await getFirestore().collection(categoryCollection).get();
    return { categories: snapshot.docs.map(normalizeCategorySnapshot) };
});

export const initializeCategoryDirectory = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
    return ensureDefaultCategoriesSeeded(getFirestore());
});

export const saveCategory = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
    await requireStaffAccount(request, 'admin');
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
    return { id, active };
});

export const deleteCategory = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
    return { id, deleted: true };
});

function isNonAnonymousUser(request) {
    return Boolean(request.auth && request.auth.token.firebase?.sign_in_provider !== 'anonymous');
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

function appendOrderActionLog(transaction, orderRef, {
    action,
    actorUid,
    actorRole,
    actorName,
    fromStatus,
    toStatus,
    reason,
    cashAmount
}) {
    const actionLogRef = orderRef.collection('actionLogs').doc();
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
        const devices = await db.collection('pushSubscriptions')
            .where('uid', '==', uid)
            .limit(50)
            .get();
        const tokenDocuments = devices.docs.filter(document =>
            typeof document.data().token === 'string' && document.data().token
        );
        for (let offset = 0; offset < tokenDocuments.length; offset += 500) {
            const batch = tokenDocuments.slice(offset, offset + 500);
            const tokens = batch.map(document => document.data().token);
            const result = await getMessaging().sendEachForMulticast({
                tokens,
                notification: { title, body },
                data: {
                    url: '/#orders',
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
                    fcmOptions: { link: `${appUrl}/#orders` }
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
            updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });

    return { registered: true };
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

export const createStaffAccount = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Staff account details are required.');
    }
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
    const phoneNumber = typeof data.phoneNumber === 'string' ? data.phoneNumber.trim() : '';
    const staffRole = data.role;
    const merchantId = typeof data.merchantId === 'string' ? data.merchantId.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        throw new HttpsError('invalid-argument', 'Enter a valid staff email address.');
    }
    if (!displayName || displayName.length > 100) {
        throw new HttpsError('invalid-argument', 'Staff name is required and must be 100 characters or fewer.');
    }
    if (!['merchant', 'rider', 'admin'].includes(staffRole)) {
        throw new HttpsError('invalid-argument', 'Choose merchant, rider, or admin for the staff role.');
    }
    if ((staffRole === 'merchant' && !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId)) ||
        (staffRole !== 'merchant' && merchantId)) {
        throw new HttpsError('invalid-argument', 'Merchant accounts must be linked to one existing business record.');
    }
    if (phoneNumber && (!/^[+0-9()\s-]{8,24}$/.test(phoneNumber) ||
        phoneNumber.replace(/\D/g, '').length < 8)) {
        throw new HttpsError('invalid-argument', 'Enter a valid staff contact number.');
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
                    merchant.town !== 'Mbale City' || merchant.sampleData === true) {
                    throw new HttpsError('failed-precondition', 'Assign merchant accounts only to a real Mbale business record, not a launch sample.');
                }
                if (currentOwnerUid && currentOwnerUid !== user.uid) {
                    throw new HttpsError('already-exists', 'That business already has a merchant account owner.');
                }
            }

            transaction.set(db.collection('staffDirectory').doc(user.uid), {
                uid: user.uid,
                email,
                displayName,
                ...(phoneNumber ? { phoneNumber } : {}),
                ...(merchantId ? { merchantId } : {}),
                role: staffRole,
                status: 'active',
                updatedAt: FieldValue.serverTimestamp(),
                ...(!originalClaims.role ? { createdAt: FieldValue.serverTimestamp() } : {})
            }, { merge: true });
            if (staffRole === 'rider') {
                transaction.set(db.collection('riderProfiles').doc(user.uid), {
                    uid: user.uid,
                    availability: 'offline',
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
    return { uid: user.uid, email, role: staffRole, created, ...(merchantId ? { merchantId } : {}) };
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
    const merchantsSnapshot = await db.collection('merchants')
        .where('town', '==', 'Mbale City')
        .limit(50)
        .get();
    const vendors = await Promise.all(merchantsSnapshot.docs
        .filter(document => isCustomerCatalogMerchant(document.data()))
        .map(async document => {
            const merchant = document.data();
            const [privateSnapshot, productsSnapshot] = await Promise.all([
                db.collection('merchantPrivate').doc(document.id).get(),
                document.ref.collection('menuItems').where('active', '==', true).limit(100).get()
            ]);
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
                sampleData: merchant.sampleData === true,
                orderingEnabled: merchant.status === 'active' &&
                    merchant.orderingEnabled === true &&
                    merchant.sampleData !== true &&
                    Boolean(privateSnapshot.data()?.ownerUid),
                orderingOpen: merchant.status === 'active' &&
                    merchant.orderingEnabled === true &&
                    merchant.orderingOpen === true &&
                    merchant.sampleData !== true &&
                    Boolean(privateSnapshot.data()?.ownerUid),
                deliveryFee: Number.isSafeInteger(merchant.deliveryFee) ? merchant.deliveryFee : null,
                minimumOrder: Number.isSafeInteger(merchant.minimumOrder) ? merchant.minimumOrder : null,
                products: productsSnapshot.docs
                    .filter(productDocument => productDocument.data().sampleData !== true)
                    .map(productDocument => ({
                        id: productDocument.id,
                        name: String(productDocument.data().name || ''),
                        category: String(productDocument.data().category || 'Menu'),
                        description: String(productDocument.data().description || ''),
                        price: Number.isSafeInteger(productDocument.data().price) ? productDocument.data().price : 0,
                        image: String(productDocument.data().image || ''),
                        addons: Array.isArray(productDocument.data().addons)
                            ? productDocument.data().addons.filter(addon =>
                                addon && typeof addon.id === 'string' &&
                                /^[a-z0-9_-]{1,80}$/.test(addon.id) &&
                                typeof addon.name === 'string' && addon.name.trim() &&
                                Number.isSafeInteger(addon.price) && addon.price > 0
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
    await requireStaffAccount(request, 'admin');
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
                status: String(merchant.status || 'pending'),
                orderingEnabled: merchant.orderingEnabled === true,
                orderingOpen: merchant.orderingOpen === true,
                ownerLinked: Boolean(privateSnapshot.data()?.ownerUid),
                activeMenuItems: menuSnapshot.docs.filter(menuItem =>
                    menuItem.data().sampleData !== true
                ).length
            };
        }));
    return { merchants };
});

export const saveMerchantCatalog = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');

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
    if (!name || name.length > 120 || !['Restaurant', 'Grocery', 'Retail', 'Pharmacy'].includes(category) ||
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
    if (!Array.isArray(products) || products.length < 1 || products.length > 100) {
        throw new HttpsError('invalid-argument', 'Add between 1 and 100 menu or catalogue items.');
    }

    const normalizedProducts = products.map((product, index) => {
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
                !Number.isSafeInteger(addon.price) || addon.price < 1 || addon.price > 1000000) {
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
            description: (product.description || '').trim().slice(0, 500),
            price: product.price,
            addons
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
        orderingOpen: false,
        sampleData: false,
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

export const activateMerchantOrdering = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
    if (merchant.sampleData === true || merchant.town !== 'Mbale City' ||
        !privateSnapshot.data()?.ownerUid || productsSnapshot.empty ||
        !Number.isSafeInteger(merchant.deliveryFee) || !Number.isSafeInteger(merchant.minimumOrder)) {
        throw new HttpsError('failed-precondition', 'A real Mbale business needs an assigned merchant, active catalogue items, and configured UGX fees before activation.');
    }
    await merchantRef.update({
        status: 'active',
        orderingEnabled: true,
        orderingOpen: false,
        orderingEnabledAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    });
    logger.info('Activated ordering for a merchant.', { merchantId, administratorUid: request.auth.uid });
    return { merchantId, status: 'active', orderingEnabled: true };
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

function validateOrderMerchant(merchant, merchantPrivate) {
    if (merchant.status !== 'active' || merchant.orderingEnabled !== true ||
        merchant.orderingOpen !== true || merchant.sampleData === true ||
        merchant.town !== 'Mbale City' ||
        typeof merchantPrivate.ownerUid !== 'string' || !merchantPrivate.ownerUid) {
        throw new HttpsError('failed-precondition', 'This restaurant is not accepting Mbale orders.');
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
        const [merchantSnapshot, merchantPrivateSnapshot] = await Promise.all([
            transaction.get(merchantRef),
            transaction.get(db.collection('merchantPrivate').doc(merchantId))
        ]);
        if (!merchantSnapshot.exists || !merchantPrivateSnapshot.exists) {
            throw new HttpsError('not-found', 'This restaurant is not available.');
        }
        const merchant = merchantSnapshot.data();
        validateOrderMerchant(merchant, merchantPrivateSnapshot.data());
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
    const normalizedItems = normalizeRequestedOrderItems(items);
    const contactPhoneE164 = normalizePhoneNumber(contactPhone);
    if (!contactPhoneE164) throw new HttpsError('invalid-argument', 'Enter a valid contact number.');

    const orderInput = {
        merchantId,
        items: normalizedItems,
        deliveryAddress: deliveryAddress.fullAddress.trim(),
        contactPhone,
        contactPhoneE164,
        recipientName,
        notes,
        tipAmount,
        needsCutlery: data.needsCutlery === true,
        expectedTotal: data.expectedTotal
    };
    const payloadHash = createHash('sha256').update(JSON.stringify(orderInput)).digest('hex');
    const db = getFirestore();
    const merchantRef = db.collection('merchants').doc(merchantId);
    const merchantPrivateRef = db.collection('merchantPrivate').doc(merchantId);
    const idempotencyRef = db.collection('orderRequests').doc(`${request.auth.uid}_${requestId}`);
    const orderRef = db.collection('orders').doc();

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

        const [merchantSnapshot, merchantPrivateSnapshot] = await Promise.all([
            transaction.get(merchantRef),
            transaction.get(merchantPrivateRef)
        ]);
        if (!merchantSnapshot.exists || !merchantPrivateSnapshot.exists) {
            throw new HttpsError('not-found', 'This restaurant is not available.');
        }
        const merchant = merchantSnapshot.data();
        const merchantPrivate = merchantPrivateSnapshot.data();
        validateOrderMerchant(merchant, merchantPrivate);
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
            paymentMethod: 'cash_on_delivery',
            status: 'new',
            riderUid: null,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        };
        transaction.create(orderRef, orderRecord);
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
        await sendOperationalNotification(
            order.merchantOwnerUid,
            'merchant-new-order',
            'New customer order',
            `Order ${order.id} is waiting in your live order inbox.`,
            order.id
        );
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
    await requireStaffAccount(request, 'merchant');

    const snapshot = await getFirestore()
        .collection('orders')
        .where('merchantOwnerUid', '==', request.auth.uid)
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
                merchantAddress: order.merchantAddress || '',
                notes: order.notes || '',
                needsCutlery: order.needsCutlery === true,
                subtotal: order.subtotal,
                deliveryFee: order.deliveryFee,
                tipAmount: order.tipAmount,
                total: order.total,
                currency: order.currency || 'UGX',
                status: order.status || 'new',
                createdAt: order.createdAt?.toDate?.().toISOString() || null
            };
        })
    };
});

export const updateMerchantOrderStatus = onCall({ region, maxInstances: 10 }, async request => {
    const merchantStaff = await requireStaffAccount(request, 'merchant');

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
        if (order.merchantOwnerUid !== request.auth.uid) {
            throw new HttpsError('permission-denied', 'This order belongs to another business.');
        }
        if (order.status === status) return { orderId, status, repeated: true };

        if (!canTransitionOrderStatus('merchant', order.status, status)) {
            throw new HttpsError('failed-precondition', `An order cannot move from ${order.status} to ${status}.`);
        }
        transaction.update(orderRef, {
            status,
            ...(status === 'cancelled' ? { cancellationReason: reason || 'Cancelled by merchant.' } : {}),
            statusHistory: appendOrderStatusHistory(order, status, request.auth.uid, 'merchant', reason),
            updatedAt: FieldValue.serverTimestamp()
        });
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
        await sendOperationalNotification(
            outcome.customerUid,
            'customer-order-status',
            'Order update',
            `Order ${orderId} is now ${status.replace('-', ' ')}.`,
            orderId
        );
    }
    return { orderId, status, repeated: outcome.repeated };
});

export const listAdminOperationalOrders = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
                riderUid: order.riderUid || '',
                adminForcedAssignment: order.adminForcedAssignment === true,
                riderOfferExpiresAt: timestampToIso(order.riderOfferExpiresAt),
                createdAt: timestampToIso(order.createdAt),
                updatedAt: timestampToIso(order.updatedAt)
            };
        })
    };
});

export const listAdminOrderActionLogs = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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

export const adminOverrideOrder = onCall({ region, maxInstances: 5 }, async request => {
    const administrator = await requireStaffAccount(request, 'admin');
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
            actionLogId
        };
    });
    await sendOperationalNotification(
        outcome.customerUid,
        'customer-order-status',
        'Order update',
        `Order ${orderId} is now ${outcome.status.replace('-', ' ')}.`,
        orderId
    );
    return outcome;
});

export const listAdminOperationalRiders = onCall({ region, maxInstances: 5 }, async request => {
    await requireStaffAccount(request, 'admin');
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
        const online = staff.status === 'active' &&
            profile.availability === 'online' &&
            lastLocationAt &&
            Date.now() - lastLocationAt.getTime() <= 120000;
        return {
            uid: document.id,
            name: staff.displayName || '',
            email: staff.email || '',
            phoneNumber: staff.phoneNumber || '',
            status: staff.status || 'unknown',
            availability: online ? 'online' : 'offline',
            lastLocationAt: timestampToIso(profile.lastLocationAt),
            activeOrderId: profile.activeOrderId || ''
        };
    }));
    return { riders };
});

export const setRiderAvailability = onCall({ region, maxInstances: 10 }, async request => {
    await requireStaffAccount(request, 'rider');
    const isOnline = request.data?.isOnline;
    if (typeof isOnline !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Rider availability must be true or false.');
    }

    let location = null;
    if (isOnline) {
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
        if (!isOnline && profile.activeOrderId) {
            const activeOrderRef = db.collection('orders').doc(profile.activeOrderId);
            const activeOrderSnapshot = await transaction.get(activeOrderRef);
            if (activeOrderSnapshot.exists &&
                ['offered', 'accepted', 'picked-up', 'in-transit'].includes(activeOrderSnapshot.data().status)) {
                throw new HttpsError('failed-precondition', 'Complete or resolve the active delivery before going offline.');
            }
        }
        transaction.set(profileRef, {
            availability: isOnline ? 'online' : 'offline',
            ...(location ? { location, lastLocationAt: FieldValue.serverTimestamp() } : {}),
            updatedAt: FieldValue.serverTimestamp(),
            ...(!isOnline ? { activeOrderId: FieldValue.delete() } : {})
        }, { merge: true });
        return { availability: isOnline ? 'online' : 'offline' };
    });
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
    const online = profile.availability === 'online' && lastLocationAt &&
        Date.now() - lastLocationAt.getTime() <= 120000;
    return {
        availability: online ? 'online' : 'offline',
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
    const administrator = await requireStaffAccount(request, 'admin');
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
        const lastLocationAt = riderProfile.lastLocationAt?.toDate?.().getTime() || 0;
        const riderIsOnline = riderProfile.availability === 'online' && now - lastLocationAt <= 120000;
        if (!riderIsOnline && !allowOffline) {
            throw new HttpsError('failed-precondition', 'The selected rider is offline or their location is stale.');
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
            riderUid,
            ...(riderIsOnline
                ? { riderOfferExpiresAt: new Date(now + 5 * 60 * 1000), adminForcedAssignment: false }
                : { riderOfferExpiresAt: FieldValue.delete(), adminForcedAssignment: true }),
            statusHistory: appendOrderStatusHistory(order, 'offered', request.auth.uid, 'admin'),
            updatedAt: FieldValue.serverTimestamp()
        });
        appendOrderActionLog(transaction, orderRef, {
            action: riderIsOnline ? 'rider_offer_sent' : 'rider_force_assigned_offline',
            actorUid: request.auth.uid,
            actorRole: 'admin',
            actorName: administrator.displayName,
            fromStatus: order.status,
            toStatus: 'offered',
            ...(!riderIsOnline ? { reason: 'Assigned by an administrator to a standby rider.' } : {})
        });
        return { orderId, riderUid, status: 'offered', awaitingRiderResponse: true };
    });
    logger.info('Admin dispatched an order to a rider.', {
        orderId,
        riderUid,
        administratorUid: request.auth.uid
    });
    await sendOperationalNotification(
        riderUid,
        'rider-delivery-offer',
        'New delivery offer',
        `Order ${orderId} is ready for your response.`,
        orderId
    );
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
                riderUid: null,
                riderOfferExpiresAt: FieldValue.delete(),
                statusHistory: appendOrderStatusHistory(order, 'ready', request.auth.uid, 'rider', 'Offer expired.'),
                updatedAt: FieldValue.serverTimestamp()
            });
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
            return { orderId, status: 'expired' };
        }

        const nextStatus = action === 'accept' ? 'accepted' : 'ready';
        if (!canTransitionOrderStatus('rider', 'offered', nextStatus)) {
            throw new HttpsError('failed-precondition', 'This offer cannot be updated.');
        }
        transaction.update(orderRef, {
            status: nextStatus,
            ...(action === 'decline' ? { riderUid: null, riderDeclineReason: reason } : {}),
            riderOfferExpiresAt: FieldValue.delete(),
            adminForcedAssignment: false,
            statusHistory: appendOrderStatusHistory(order, nextStatus, request.auth.uid, 'rider', reason),
            updatedAt: FieldValue.serverTimestamp()
        });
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
        return { orderId, status: nextStatus, customerUid: order.customerUid };
    });
    if (outcome.status === 'accepted') {
        await sendOperationalNotification(
            outcome.customerUid,
            'customer-rider-assigned',
            'A rider accepted your order',
            `A rider is now assigned to order ${orderId}.`,
            orderId
        );
    }
    return { orderId, status: outcome.status };
});

export const updateRiderOrderStatus = onCall({ region, maxInstances: 10 }, async request => {
    const riderStaff = await requireStaffAccount(request, 'rider');
    const orderId = validateOrderId(request.data?.orderId);
    const nextStatus = request.data?.status;
    if (!['arrived', 'picked-up', 'in-transit', 'delivered'].includes(nextStatus)) {
        throw new HttpsError('invalid-argument', 'Choose a valid delivery status.');
    }

    const db = getFirestore();
    const orderRef = db.collection('orders').doc(orderId);
    const profileRef = db.collection('riderProfiles').doc(request.auth.uid);
    const outcome = await db.runTransaction(async transaction => {
        const [orderSnapshot, profileSnapshot] = await Promise.all([
            transaction.get(orderRef),
            transaction.get(profileRef)
        ]);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This delivery no longer exists.');
        const order = orderSnapshot.data();
        const profile = profileSnapshot.data() || {};
        if (order.riderUid !== request.auth.uid || profile.activeOrderId !== orderId) {
            throw new HttpsError('permission-denied', 'This delivery is not assigned to your rider account.');
        }
        if (!canTransitionOrderStatus('rider', order.status, nextStatus)) {
            throw new HttpsError('failed-precondition', `A delivery cannot move from ${order.status} to ${nextStatus}.`);
        }

        transaction.update(orderRef, {
            status: nextStatus,
            statusHistory: appendOrderStatusHistory(order, nextStatus, request.auth.uid, 'rider'),
            updatedAt: FieldValue.serverTimestamp()
        });
        appendOrderActionLog(transaction, orderRef, {
            action: nextStatus,
            actorUid: request.auth.uid,
            actorRole: 'rider',
            actorName: riderStaff.displayName,
            fromStatus: order.status,
            toStatus: nextStatus
        });
        if (nextStatus === 'delivered') {
            transaction.update(profileRef, {
                activeOrderId: FieldValue.delete(),
                updatedAt: FieldValue.serverTimestamp()
            });
        }
        return { orderId, status: nextStatus, customerUid: order.customerUid };
    });
    await sendOperationalNotification(
        outcome.customerUid,
        'customer-delivery-status',
        'Delivery update',
        `Order ${orderId} is now ${nextStatus.replace('-', ' ')}.`,
        orderId
    );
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
            if (didExpire) expiredCount += 1;
        } catch (error) {
            logger.error('Failed to expire a rider offer.', {
                orderId: offerDocument.id,
                error
            });
        }
    }
    if (expiredCount) logger.info('Expired rider offers.', { expiredCount });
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
