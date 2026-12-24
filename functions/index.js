import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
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
const marketingMessages = [
    { title: 'Fresh picks are waiting', body: 'Explore local meals and discover something delicious on Ingofood.' },
    { title: 'Find your next favorite', body: 'Browse Ingofood for fresh meals from local restaurants.' },
    { title: 'Make today more delicious', body: 'Your next meal is just a tap away with Ingofood.' },
    { title: 'Good food, delivered', body: 'Open Ingofood and find a meal you will love.' }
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
                icon: `${appUrl}/assets/ingofood-pwa-192.png`,
                badge: `${appUrl}/assets/ingofood-pwa-192.png`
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

export const scheduledPushNotifications = onSchedule({
    region: schedulerRegion,
    schedule: '0,30 * * * *',
    timeZone: 'Africa/Kampala',
    retryCount: 0,
    maxInstances: 1
}, async event => {
    const messaging = getMessaging();
    const scheduleTime = Date.parse(event.scheduleTime) || Date.now();
    const messageIndex = Math.floor(scheduleTime / (30 * 60 * 1000)) % marketingMessages.length;
    const message = marketingMessages[messageIndex];

    const messageId = await messaging.send({
        topic: marketingTopic,
        notification: message,
        data: { url: '/' },
        webpush: {
            notification: {
                icon: `${appUrl}/assets/ingofood-pwa-192.png`,
                badge: `${appUrl}/assets/ingofood-pwa-192.png`
            },
            fcmOptions: { link: `${appUrl}/` }
        }
    });
    logger.info('Sent scheduled marketing push notification.', {
        messageId,
        scheduleTime: event.scheduleTime,
        topic: marketingTopic
    });
    await sendAppUpdateIfVersionChanged(messaging);
});
