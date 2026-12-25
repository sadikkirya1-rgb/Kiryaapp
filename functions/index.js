import { createHash, randomBytes } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/logger';
import { onSchedule } from 'firebase-functions/v2/scheduler';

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

const launchCatalog = [
    {
        id: 'UG-MBL-V008',
        name: 'Elgon Home Supplies',
        category: 'Retail',
        address: 'Mbale Central Market, Mbale City',
        landmark: 'Mbale Central Market',
        coordinates: { latitude: 1.0784, longitude: 34.1810 },
        products: [
            { name: 'Rechargeable LED Lamp', category: 'Home essentials', description: 'Rechargeable lamp for home and study use.', price: 45000 },
            { name: 'USB-C Charging Cable', category: 'Electronics', description: 'Durable 1 metre USB-C charging cable.', price: 15000 },
            { name: 'Cooking Oil (5L)', category: 'Groceries', description: 'Five-litre bottle of cooking oil.', price: 28000 }
        ]
    },
    {
        id: 'UG-MBL-V012',
        name: 'Mbale Fresh Basket',
        category: 'Grocery',
        address: 'Mbale Central Market, Mbale City',
        landmark: 'Mbale Central Market',
        coordinates: { latitude: 1.0788, longitude: 34.1804 },
        products: [
            { name: 'Matooke Bunch', category: 'Fresh produce', description: 'Fresh local matooke, market selected.', price: 10000 },
            { name: 'Farm Eggs (Tray)', category: 'Dairy & eggs', description: 'Tray of fresh farm eggs.', price: 18000 },
            { name: 'Fresh Tomatoes (1kg)', category: 'Fresh produce', description: 'Ripe tomatoes for everyday cooking.', price: 6000 }
        ]
    },
    {
        id: 'UG-MBL-V013',
        name: 'Mbale Kitchen',
        category: 'Restaurant',
        address: 'Mbale Central Market, Mbale City',
        landmark: 'Mbale Central Market',
        coordinates: { latitude: 1.0779, longitude: 34.1816 },
        products: [
            { name: 'Beef Pilau', category: 'Local meals', description: 'Spiced rice served with tender beef.', price: 18000 },
            { name: 'Grilled Chicken Meal', category: 'Chicken', description: 'Grilled chicken served with a choice of sides.', price: 25000 },
            { name: 'Egg Rolex', category: 'Quick bites', description: 'Chapati rolled with egg and fresh vegetables.', price: 5000 }
        ]
    },
    {
        id: 'UG-MBL-V014',
        name: 'Mbale Care Pharmacy',
        category: 'Pharmacy',
        address: 'Mbale Regional Referral Hospital, Mbale City',
        landmark: 'Mbale Regional Referral Hospital',
        coordinates: { latitude: 1.0820, longitude: 34.1768 },
        products: [
            { name: 'First Aid Kit', category: 'First aid', description: 'Basic home first aid supplies.', price: 30000 },
            { name: 'Hand Sanitizer (500ml)', category: 'Hygiene', description: 'Alcohol-based hand sanitizer.', price: 12000 },
            { name: 'Vitamin C Tablets', category: 'Vitamins', description: 'Vitamin C supplement pack.', price: 18000 }
        ]
    }
];

function isNonAnonymousUser(request) {
    return Boolean(request.auth && request.auth.token.firebase?.sign_in_provider !== 'anonymous');
}

const marketingMessages = [
    { title: 'Mbale beef pilau', body: "Mbale local-kitchen pick: beef pilau. Sample menu price USh 18,000; check today's availability in Ingofood." },
    { title: 'Mbale grilled chicken', body: "Mbale local-kitchen pick: grilled chicken meal. Sample menu price USh 25,000; check today's availability in Ingofood." },
    { title: 'Mbale egg rolex', body: "Mbale local-kitchen pick: egg rolex. Sample menu price USh 5,000; check today's availability in Ingofood." },
    { title: 'Malewa and matooke', body: "Mbale local-kitchen pick: malewa stew with matooke. Sample menu price USh 15,000; check today's availability in Ingofood." },
    { title: 'Malewa groundnut sauce', body: "Mbale local-kitchen pick: malewa in groundnut sauce. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Mbale kikomando', body: "Mbale local-kitchen pick: kikomando with beans and chapati. Sample menu price USh 8,000; check today's availability in Ingofood." },
    { title: 'Beef rolex in Mbale', body: "Mbale local-kitchen pick: beef rolex. Sample menu price USh 10,000; check today's availability in Ingofood." },
    { title: 'Chicken rolex in Mbale', body: "Mbale local-kitchen pick: chicken rolex. Sample menu price USh 9,000; check today's availability in Ingofood." },
    { title: 'Chapati and egg', body: "Mbale local-kitchen pick: chapati with egg. Sample menu price USh 6,000; check today's availability in Ingofood." },
    { title: 'Matooke and beef stew', body: "Mbale local-kitchen pick: matooke with beef stew. Sample menu price USh 18,000; check today's availability in Ingofood." },
    { title: 'Matooke with groundnuts', body: "Mbale local-kitchen pick: matooke with groundnut sauce. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Posho and beans', body: "Mbale local-kitchen pick: posho with beans. Sample menu price USh 8,000; check today's availability in Ingofood." },
    { title: 'Posho and beef', body: "Mbale local-kitchen pick: posho with beef stew. Sample menu price USh 15,000; check today's availability in Ingofood." },
    { title: 'Rice and beans', body: "Mbale local-kitchen pick: rice with beans. Sample menu price USh 9,000; check today's availability in Ingofood." },
    { title: 'Chicken stew and rice', body: "Mbale local-kitchen pick: chicken stew with rice. Sample menu price USh 20,000; check today's availability in Ingofood." },
    { title: 'Goat pilau', body: "Mbale local-kitchen pick: spiced goat pilau. Sample menu price USh 22,000; check today's availability in Ingofood." },
    { title: 'Chicken pilau', body: "Mbale local-kitchen pick: chicken pilau. Sample menu price USh 20,000; check today's availability in Ingofood." },
    { title: 'Beef katogo', body: "Mbale local-kitchen pick: beef katogo. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Chicken katogo', body: "Mbale local-kitchen pick: chicken katogo. Sample menu price USh 15,000; check today's availability in Ingofood." },
    { title: 'Matooke and offal', body: "Mbale local-kitchen pick: matooke with offal stew. Sample menu price USh 16,000; check today's availability in Ingofood." },
    { title: 'Fish stew and matooke', body: "Mbale local-kitchen pick: fish stew with matooke. Sample menu price USh 20,000; check today's availability in Ingofood." },
    { title: 'Fried tilapia and posho', body: "Mbale local-kitchen pick: fried tilapia with posho. Sample menu price USh 24,000; check today's availability in Ingofood." },
    { title: 'Tilapia and matooke', body: "Mbale local-kitchen pick: tilapia with matooke. Sample menu price USh 28,000; check today's availability in Ingofood." },
    { title: 'Goat stew and rice', body: "Mbale local-kitchen pick: goat stew with rice. Sample menu price USh 22,000; check today's availability in Ingofood." },
    { title: 'Beef stew and rice', body: "Mbale local-kitchen pick: beef stew with rice. Sample menu price USh 18,000; check today's availability in Ingofood." },
    { title: 'Fried chicken and chips', body: "Mbale local-kitchen pick: fried chicken with chips. Sample menu price USh 22,000; check today's availability in Ingofood." },
    { title: 'Grilled chicken and posho', body: "Mbale local-kitchen pick: grilled chicken with posho. Sample menu price USh 25,000; check today's availability in Ingofood." },
    { title: 'Mbale chicken wings', body: "Mbale local-kitchen pick: chicken wings. Sample menu price USh 18,000; check today's availability in Ingofood." },
    { title: 'Cassava and groundnuts', body: "Mbale local-kitchen pick: cassava with groundnut sauce. Sample menu price USh 10,000; check today's availability in Ingofood." },
    { title: 'Sweet potatoes and peas', body: "Mbale local-kitchen pick: sweet potatoes with peas. Sample menu price USh 10,000; check today's availability in Ingofood." },
    { title: 'Pumpkin and beans', body: "Mbale local-kitchen pick: pumpkin with beans. Sample menu price USh 9,000; check today's availability in Ingofood." },
    { title: 'Millet bread and groundnuts', body: "Mbale local-kitchen pick: millet bread with groundnut sauce. Sample menu price USh 10,000; check today's availability in Ingofood." },
    { title: 'Matooke and peas', body: "Mbale local-kitchen pick: matooke with peas. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Matooke and greens', body: "Mbale local-kitchen pick: matooke with local greens. Sample menu price USh 10,000; check today's availability in Ingofood." },
    { title: 'Vegetable pilau', body: "Mbale local-kitchen pick: vegetable pilau. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Beans and chapati', body: "Mbale local-kitchen pick: beans with chapati. Sample menu price USh 9,000; check today's availability in Ingofood." },
    { title: 'Chapati rolex with tomato', body: "Mbale local-kitchen pick: egg rolex with fresh tomato. Sample menu price USh 7,000; check today's availability in Ingofood." },
    { title: 'Beef chapati wrap', body: "Mbale local-kitchen pick: beef chapati wrap. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Chicken chapati wrap', body: "Mbale local-kitchen pick: chicken chapati wrap. Sample menu price USh 12,000; check today's availability in Ingofood." },
    { title: 'Samosa snack', body: "Mbale local-kitchen pick: two samosas. Sample menu price USh 5,000; check today's availability in Ingofood." },
    { title: 'Fresh mandazi', body: "Mbale local-kitchen pick: three mandazi. Sample menu price USh 3,000; check today's availability in Ingofood." },
    { title: 'Roasted gonja', body: "Mbale local-kitchen pick: roasted gonja. Sample menu price USh 5,000; check today's availability in Ingofood." },
    { title: 'Cassava chips', body: "Mbale local-kitchen pick: cassava chips. Sample menu price USh 6,000; check today's availability in Ingofood." },
    { title: 'Roasted maize', body: "Mbale local-kitchen pick: roasted maize. Sample menu price USh 3,000; check today's availability in Ingofood." },
    { title: 'Maize and beans', body: "Mbale local-kitchen pick: maize with beans. Sample menu price USh 8,000; check today's availability in Ingofood." },
    { title: 'Passion fruit juice', body: "Mbale local-kitchen pick: fresh passion fruit juice. Sample menu price USh 4,000; check today's availability in Ingofood." },
    { title: 'Tea and chapati', body: "Mbale local-kitchen pick: tea with chapati. Sample menu price USh 6,000; check today's availability in Ingofood." },
    { title: 'Rolex and passion juice', body: "Mbale local-kitchen pick: egg rolex with passion fruit juice. Sample menu price USh 9,000; check today's availability in Ingofood." },
    { title: 'Millet porridge and mandazi', body: "Mbale local-kitchen pick: millet porridge with mandazi. Sample menu price USh 7,000; check today's availability in Ingofood." },
    { title: 'A Mbale breakfast plate', body: "Mbale local-kitchen pick: katogo with a cup of tea. Sample menu price USh 14,000; check today's availability in Ingofood." }
];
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
    if (!data.appUpdates && !data.marketing) {
        throw new HttpsError('invalid-argument', 'Select at least one notification type.');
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
        (data.phoneNumber !== undefined && typeof data.phoneNumber !== 'string')) {
        throw new HttpsError('invalid-argument', 'Name and phone number must be text.');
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
        phoneReviewStatus: phoneChanged
            ? 'pending'
            : currentData.phoneReviewStatus || 'not_provided',
        ...(currentProfile.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    return { saved: true, phoneReviewStatus: phoneChanged ? 'pending' : currentData.phoneReviewStatus || 'not_provided' };
});

export const createStaffAccount = onCall({ region, maxInstances: 5 }, async request => {
    if (!isNonAnonymousUser(request) || request.auth.token.role !== 'admin') {
        throw new HttpsError('permission-denied', 'Only an app administrator can create staff accounts.');
    }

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
    await bootstrapRef.set({
        uid: user.uid,
        email: initialAdminEmail,
        status: 'complete',
        updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });

    logger.info('Bootstrapped the first administrator.', { uid: user.uid });
    return { role: 'admin', bootstrapped: true };
});

async function seedLaunchCatalog(db) {
    const seedRef = db.collection('platformConfig').doc('launchCatalogSeed');
    await db.runTransaction(async transaction => {
        const seedSnapshot = await transaction.get(seedRef);
        if (seedSnapshot.exists) return;

        const plans = [];
        for (const vendor of launchCatalog) {
            const merchantRef = db.collection('merchants').doc(vendor.id);
            const merchantSnapshot = await transaction.get(merchantRef);
            if (merchantSnapshot.exists) continue;

            const products = vendor.products.map((product, index) => {
                const productId = `launch-${index + 1}`;
                return {
                    ref: merchantRef.collection('menuItems').doc(productId),
                    data: { ...product, active: true, sampleData: true }
                };
            });
            const productSnapshots = await Promise.all(products.map(product => transaction.get(product.ref)));
            plans.push({ vendor, merchantRef, products, productSnapshots });
        }

        for (const { vendor, merchantRef, products, productSnapshots } of plans) {
            transaction.create(merchantRef, {
                name: vendor.name,
                category: vendor.category,
                address: vendor.address,
                region: 'Eastern',
                district: 'Mbale District',
                town: 'Mbale City',
                landmark: vendor.landmark,
                coordinates: vendor.coordinates,
                status: 'active',
                orderingEnabled: false,
                deliveryFee: 0,
                minimumOrder: 0,
                sampleData: true,
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });
            products.forEach((product, index) => {
                if (!productSnapshots[index].exists) {
                    transaction.create(product.ref, {
                        ...product.data,
                        createdAt: FieldValue.serverTimestamp(),
                        updatedAt: FieldValue.serverTimestamp()
                    });
                }
            });
        }
        transaction.create(seedRef, {
            status: 'complete',
            vendorCount: plans.length,
            createdAt: FieldValue.serverTimestamp()
        });
    });
}

export const listCustomerCatalog = onCall({ region, maxInstances: 5 }, async () => {
    const db = getFirestore();
    await seedLaunchCatalog(db);
    const merchantsSnapshot = await db.collection('merchants')
        .where('town', '==', 'Mbale City')
        .limit(50)
        .get();
    const vendors = await Promise.all(merchantsSnapshot.docs
        .filter(document => document.data().status === 'active')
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
                deliveryFee: Number.isSafeInteger(merchant.deliveryFee) ? merchant.deliveryFee : null,
                minimumOrder: Number.isSafeInteger(merchant.minimumOrder) ? merchant.minimumOrder : null,
                products: productsSnapshot.docs.map(productDocument => ({
                    id: productDocument.id,
                    name: String(productDocument.data().name || ''),
                    category: String(productDocument.data().category || 'Menu'),
                    description: String(productDocument.data().description || ''),
                    price: Number.isSafeInteger(productDocument.data().price) ? productDocument.data().price : 0,
                    image: String(productDocument.data().image || '')
                })).filter(product => product.name && product.price > 0)
            };
        }));
    return { vendors: vendors.filter(vendor => vendor.products.length > 0) };
});

export const saveMerchantCatalog = onCall({ region, maxInstances: 5 }, async request => {
    if (!isNonAnonymousUser(request) || request.auth.token.role !== 'admin') {
        throw new HttpsError('permission-denied', 'Only an app administrator can manage business listings.');
    }

    const data = request.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpsError('invalid-argument', 'Business details are required.');
    }
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const category = data.category;
    const address = typeof data.address === 'string' ? data.address.trim() : '';
    const landmark = typeof data.landmark === 'string' ? data.landmark.trim() : '';
    const merchantId = typeof data.merchantId === 'string' ? data.merchantId.trim() : '';
    const deliveryFee = data.deliveryFee;
    const minimumOrder = data.minimumOrder;
    const products = data.products;
    if (!name || name.length > 120 || !['Restaurant', 'Grocery', 'Retail', 'Pharmacy'].includes(category) ||
        address.length < 8 || address.length > 300 || !landmark || landmark.length > 120 ||
        (merchantId && !/^[A-Za-z0-9_-]{1,120}$/.test(merchantId))) {
        throw new HttpsError('invalid-argument', 'Business name, category, Mbale address, landmark, or business ID is invalid.');
    }
    if (!Number.isSafeInteger(deliveryFee) || deliveryFee < 0 || deliveryFee > 1000000 ||
        !Number.isSafeInteger(minimumOrder) || minimumOrder < 0 || minimumOrder > 10000000) {
        throw new HttpsError('invalid-argument', 'Delivery fee and minimum order must be valid UGX whole amounts.');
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
        return {
            id: `item-${slug || 'product'}-${index + 1}`,
            name: product.name.trim(),
            category: product.category.trim(),
            description: (product.description || '').trim().slice(0, 500),
            price: product.price
        };
    });
    if (new Set(normalizedProducts.map(product => product.id)).size !== normalizedProducts.length) {
        throw new HttpsError('invalid-argument', 'Catalogue item names must be unique.');
    }

    const db = getFirestore();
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
        category,
        address,
        region: 'Eastern',
        district: 'Mbale District',
        town: 'Mbale City',
        landmark,
        currency: 'UGX',
        deliveryFee,
        minimumOrder,
        status,
        orderingEnabled: false,
        sampleData: false,
        updatedAt: FieldValue.serverTimestamp(),
        ...(!existingSnapshot.exists ? { createdAt: FieldValue.serverTimestamp() } : {})
    }, { merge: true });
    await batch.commit();
    return { merchantId: merchantRef.id, status, orderingEnabled: false };
});

export const activateMerchantOrdering = onCall({ region, maxInstances: 5 }, async request => {
    if (!isNonAnonymousUser(request) || request.auth.token.role !== 'admin') {
        throw new HttpsError('permission-denied', 'Only an app administrator can activate a business.');
    }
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
        orderingEnabledAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
    });
    logger.info('Activated ordering for a merchant.', { merchantId, administratorUid: request.auth.uid });
    return { merchantId, status: 'active', orderingEnabled: true };
});

export const createCashOnDeliveryOrder = onCall({ region, maxInstances: 10 }, async request => {
    if (!isNonAnonymousUser(request)) throw new HttpsError('unauthenticated', 'A customer account is required to place an order.');
    if ((request.auth.token.role || 'user') !== 'user') {
        throw new HttpsError('permission-denied', 'Only customer accounts can place customer orders.');
    }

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
    if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
        throw new HttpsError('invalid-argument', 'An order must contain between 1 and 30 menu items.');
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
    const tipAmount = data.tipAmount === undefined ? 0 : data.tipAmount;
    if (data.needsCutlery !== undefined && typeof data.needsCutlery !== 'boolean') {
        throw new HttpsError('invalid-argument', 'Cutlery preference must be true or false.');
    }
    if (recipientName.length > 100 || notes.length > 500 ||
        !Number.isSafeInteger(tipAmount) || tipAmount < 0 || tipAmount > 100000) {
        throw new HttpsError('invalid-argument', 'Recipient details, notes, or tip amount are invalid.');
    }

    const normalizedItems = items.map(item => {
        if (!item || typeof item !== 'object' ||
            typeof item.productId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(item.productId) ||
            !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 30) {
            throw new HttpsError('invalid-argument', 'A menu item or quantity is invalid.');
        }
        return { productId: item.productId, quantity: item.quantity };
    });
    if (new Set(normalizedItems.map(item => item.productId)).size !== normalizedItems.length) {
        throw new HttpsError('invalid-argument', 'Combine duplicate menu items before ordering.');
    }

    const orderInput = {
        merchantId,
        items: normalizedItems,
        deliveryAddress: deliveryAddress.fullAddress.trim(),
        contactPhone,
        recipientName,
        notes,
        tipAmount,
        needsCutlery: data.needsCutlery === true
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
        if (merchant.status !== 'active' || merchant.orderingEnabled !== true || merchant.sampleData === true ||
            merchant.town !== 'Mbale City' ||
            typeof merchantPrivate.ownerUid !== 'string' || !merchantPrivate.ownerUid) {
            throw new HttpsError('failed-precondition', 'This restaurant is not accepting Mbale orders.');
        }
        if (!Number.isSafeInteger(merchant.deliveryFee) || merchant.deliveryFee < 0) {
            throw new HttpsError('failed-precondition', 'This restaurant has not configured a delivery fee.');
        }
        if (!Number.isSafeInteger(merchant.minimumOrder) || merchant.minimumOrder < 0) {
            throw new HttpsError('failed-precondition', 'This restaurant has not configured a minimum order.');
        }

        const lines = [];
        for (const item of normalizedItems) {
            const productRef = merchantRef.collection('menuItems').doc(item.productId);
            const productSnapshot = await transaction.get(productRef);
            if (!productSnapshot.exists) throw new HttpsError('not-found', 'A menu item is no longer available.');
            const product = productSnapshot.data();
            if (product.active !== true || !Number.isSafeInteger(product.price) || product.price < 1 ||
                typeof product.name !== 'string' || !product.name.trim() || product.name.length > 160) {
                throw new HttpsError('failed-precondition', 'A menu item is unavailable or has an invalid price.');
            }
            lines.push({
                productId: item.productId,
                name: String(product.name || ''),
                unitPrice: product.price,
                quantity: item.quantity,
                lineTotal: product.price * item.quantity
            });
        }

        const subtotal = lines.reduce((sum, item) => sum + item.lineTotal, 0);
        if (!Number.isSafeInteger(subtotal) || tipAmount > subtotal) {
            throw new HttpsError('invalid-argument', 'The order total is invalid.');
        }
        if (subtotal < merchant.minimumOrder) {
            throw new HttpsError('failed-precondition', 'The restaurant minimum order has not been met.');
        }

        const total = subtotal + merchant.deliveryFee + tipAmount;
        if (!Number.isSafeInteger(total)) {
            throw new HttpsError('failed-precondition', 'The order total is too large to process.');
        }
        const orderRecord = {
            customerUid: request.auth.uid,
            customerEmail: request.auth.token.email || '',
            merchantId,
            merchantOwnerUid: merchantPrivate.ownerUid,
            merchantName: String(merchant.name || ''),
            items: lines,
            deliveryAddress: deliveryAddress.fullAddress.trim(),
            contactPhone,
            recipientName,
            notes,
            needsCutlery: data.needsCutlery === true,
            subtotal,
            deliveryFee: merchant.deliveryFee,
            tipAmount,
            total,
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
            subtotal,
            deliveryFee: merchant.deliveryFee,
            total,
            createdAt: FieldValue.serverTimestamp()
        });
        return { id: orderRef.id, repeated: false, subtotal, deliveryFee: merchant.deliveryFee, total };
    });

    logger.info('Created cash-on-delivery order.', {
        orderId: order.id,
        customerUid: request.auth.uid,
        merchantId,
        repeated: order.repeated
    });
    return order;
});

export const listCustomerOrders = onCall({ region, maxInstances: 10 }, async request => {
    if (!isNonAnonymousUser(request)) throw new HttpsError('unauthenticated', 'A customer account is required to view orders.');
    if ((request.auth.token.role || 'user') !== 'user') {
        throw new HttpsError('permission-denied', 'Only customer accounts can view customer order history.');
    }

    const snapshot = await getFirestore()
        .collection('orders')
        .where('customerUid', '==', request.auth.uid)
        .orderBy('createdAt', 'desc')
        .limit(50)
        .get();
    return {
        orders: snapshot.docs.map(document => {
            const order = document.data();
            return {
                id: document.id,
                merchantName: order.merchantName || '',
                items: Array.isArray(order.items) ? order.items : [],
                deliveryAddress: order.deliveryAddress || '',
                total: order.total,
                currency: order.currency || 'UGX',
                status: order.status || 'new',
                createdAt: order.createdAt?.toDate?.().toISOString() || null,
                updatedAt: order.updatedAt?.toDate?.().toISOString() || null
            };
        })
    };
});

export const listMerchantOrders = onCall({ region, maxInstances: 10 }, async request => {
    if (!isNonAnonymousUser(request)) throw new HttpsError('unauthenticated', 'A merchant account is required to view orders.');
    if (request.auth.token.role !== 'merchant') {
        throw new HttpsError('permission-denied', 'Only merchant accounts can view merchant orders.');
    }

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
    if (!isNonAnonymousUser(request)) throw new HttpsError('unauthenticated', 'A merchant account is required to update orders.');
    if (request.auth.token.role !== 'merchant') {
        throw new HttpsError('permission-denied', 'Only merchant accounts can update merchant orders.');
    }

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

    const orderRef = getFirestore().collection('orders').doc(orderId);
    return getFirestore().runTransaction(async transaction => {
        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists) throw new HttpsError('not-found', 'This order does not exist.');
        const order = orderSnapshot.data();
        if (order.merchantOwnerUid !== request.auth.uid) {
            throw new HttpsError('permission-denied', 'This order belongs to another business.');
        }
        if (order.status === status) return { orderId, status, repeated: true };

        const transitions = {
            new: ['preparing', 'cancelled'],
            preparing: ['ready', 'cancelled']
        };
        if (!transitions[order.status]?.includes(status)) {
            throw new HttpsError('failed-precondition', `An order cannot move from ${order.status} to ${status}.`);
        }
        const updatedAt = new Date().toISOString();
        const statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
        transaction.update(orderRef, {
            status,
            ...(status === 'cancelled' ? { cancellationReason: reason || 'Cancelled by merchant.' } : {}),
            statusHistory: [...statusHistory, {
                status,
                at: updatedAt,
                actor: request.auth.uid
            }],
            updatedAt: FieldValue.serverTimestamp()
        });
        return { orderId, status, repeated: false };
    });
});

export const scheduledPushNotifications = onSchedule({
    region: schedulerRegion,
    schedule: '0 * * * *',
    timeZone: 'Africa/Kampala',
    retryCount: 0,
    maxInstances: 1
}, async event => {
    const messaging = getMessaging();
    const scheduleTime = Date.parse(event.scheduleTime) || Date.now();
    const marketingSettings = await getFirestore()
        .collection('notificationSettings')
        .doc('marketing')
        .get();
    if (marketingSettings.data()?.enabled === true) {
        const messageIndex = Math.floor(scheduleTime / (60 * 60 * 1000)) % marketingMessages.length;
        const message = marketingMessages[messageIndex];
        const messageId = await messaging.send({
            topic: marketingTopic,
            notification: message,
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
        logger.info('Sent scheduled marketing push notification.', {
            messageId,
            scheduleTime: event.scheduleTime,
            topic: marketingTopic
        });
    } else {
        logger.info('Skipped scheduled marketing push; campaigns are not approved.', {
            scheduleTime: event.scheduleTime
        });
    }
    await sendAppUpdateIfVersionChanged(messaging);
});
