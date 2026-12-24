import { firebaseSdkUrl, getFirebaseApp } from './firebase.js';

const webPushVapidKey = 'BDD5keKbnjo3lidVZ8V_8y7mI0FylgJfKmt1Zgif984sIFYBn-oIObl9rDU10vjhtbDvxnnVEz79DPH3WkM_0lQ';
let foregroundMessagingReady = false;

function getRole() {
    const pathRole = window.location.pathname.match(/\/apps\/(user|rider|merchant|admin)(?:\/|$)/i)?.[1]?.toLowerCase();
    const hashRole = window.location.hash.slice(1).toLowerCase();
    const role = pathRole || hashRole;
    return ['user', 'rider', 'merchant', 'admin'].includes(role) ? role : 'user';
}

function showForegroundMessages(messagingSdk, messaging) {
    if (foregroundMessagingReady) return;
    foregroundMessagingReady = true;
    messagingSdk.onMessage(messaging, payload => {
        const title = payload.notification?.title || payload.data?.title || 'Ingofood';
        const options = {
            body: payload.notification?.body || payload.data?.body || '',
            icon: '/assets/ingofood-pwa-192.png',
            badge: '/assets/ingofood-pwa-192.png',
            data: { url: payload.data?.url || '/' }
        };
        navigator.serviceWorker.ready
            .then(registration => registration.showNotification(title, options))
            .catch(error => console.error('Unable to show an Ingofood notification.', error));
    });
}

export async function enablePushNotifications(preferences) {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
        throw new Error('Push notifications are not supported in this browser.');
    }
    if (Notification.permission !== 'granted') {
        throw new Error('Notification permission has not been granted.');
    }

    const app = await getFirebaseApp();
    const [messagingSdk, authSdk, functionsSdk] = await Promise.all([
        import(`${firebaseSdkUrl}/firebase-messaging.js`),
        import(`${firebaseSdkUrl}/firebase-auth.js`),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);

    if (!await messagingSdk.isSupported()) {
        throw new Error('Firebase push notifications are not supported in this browser.');
    }

    const messaging = messagingSdk.getMessaging(app);
    const registration = await navigator.serviceWorker.ready;
    const token = await messagingSdk.getToken(messaging, {
        vapidKey: webPushVapidKey,
        serviceWorkerRegistration: registration
    });
    if (!token) throw new Error('Firebase did not return a push token.');

    const auth = authSdk.getAuth(app);
    if (!auth.currentUser) await authSdk.signInAnonymously(auth);

    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const registerSubscription = functionsSdk.httpsCallable(functions, 'registerPushSubscription');
    await registerSubscription({
        token,
        role: getRole(),
        appUpdates: preferences.appUpdates === true,
        marketing: preferences.marketing === true
    });

    showForegroundMessages(messagingSdk, messaging);
}

export async function disablePushNotifications() {
    const app = await getFirebaseApp();
    const [messagingSdk, authSdk, functionsSdk] = await Promise.all([
        import(`${firebaseSdkUrl}/firebase-messaging.js`),
        import(`${firebaseSdkUrl}/firebase-auth.js`),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const messaging = messagingSdk.getMessaging(app);

    if (Notification.permission === 'granted') {
        const registration = await navigator.serviceWorker.ready;
        const token = await messagingSdk.getToken(messaging, {
            vapidKey: webPushVapidKey,
            serviceWorkerRegistration: registration
        });
        if (token) {
            const auth = authSdk.getAuth(app);
            if (!auth.currentUser) await authSdk.signInAnonymously(auth);
            const functions = functionsSdk.getFunctions(app, 'africa-south1');
            const unregisterSubscription = functionsSdk.httpsCallable(functions, 'unregisterPushSubscription');
            await unregisterSubscription({ token });
        }
    }

    await messagingSdk.deleteToken(messaging);
}
