import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { HttpsError, onCall } from 'firebase-functions/v2/https';

if (getApps().length === 0) initializeApp();

const region = 'africa-south1';
const roles = ['user', 'rider', 'merchant', 'admin'];
const appUpdateTopic = 'ingofood_app_updates';
const marketingTopic = 'ingofood_marketing';
const roleTopics = roles.map(role => `ingofood_role_${role}`);
const allTopics = [appUpdateTopic, marketingTopic, ...roleTopics];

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
        messaging.subscribeToTopic(data.token, `ingofood_role_${data.role}`),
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
