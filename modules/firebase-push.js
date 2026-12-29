import { firebaseSdkUrl, getFirebaseApp } from './firebase.js';

const webPushVapidKey = 'BDD5keKbnjo3lidVZ8V_8y7mI0FylgJfKmt1Zgif984sIFYBn-oIObl9rDU10vjhtbDvxnnVEz79DPH3WkM_0lQ';
const notificationIcon = '/assets/ingofood-pwa-512.png';
let foregroundMessagingReady = false;

async function getRole(auth) {
    const user = auth.currentUser;
    if (!user || user.isAnonymous) return 'user';
    const token = await user.getIdTokenResult();
    const role = token.claims.role;
    if (role === undefined) return 'user';
    if (['user', 'rider', 'merchant', 'admin'].includes(role)) return role;
    throw new Error('This account has an unsupported notification role.');
}

async function getServiceWorkerRegistration() {
    const previewHostnames = ['github.dev', 'githubpreview.dev', 'app.github.dev'];
    const isPwaPreviewHost = previewHostnames.some(hostname =>
        window.location.hostname === hostname || window.location.hostname.endsWith(`.${hostname}`)
    );
    if (isPwaPreviewHost) {
        throw new Error('Push notifications are disabled in GitHub preview environments.');
    }
    const registration = await navigator.serviceWorker.register('/service-worker.js', {
        scope: '/',
        updateViaCache: 'none'
    });
    return registration.active ? registration : navigator.serviceWorker.ready;
}

function showForegroundMessages(messagingSdk, messaging, registration) {
    if (foregroundMessagingReady) return;
    foregroundMessagingReady = true;
    messagingSdk.onMessage(messaging, payload => {
        const title = payload.notification?.title || payload.data?.title || 'Ingofood';
        const options = {
            body: payload.notification?.body || payload.data?.body || '',
            icon: notificationIcon,
            badge: '/assets/food-delivery-rider-badge-96.png',
            requireInteraction: true,
            vibrate: [200, 100, 200],
            tag: payload.data?.notificationType && payload.data?.orderId
                ? `${payload.data.notificationType}-${payload.data.orderId}`
                : payload.data?.notificationType || 'ingofood',
            data: { url: payload.data?.url || '/' }
        };
        registration.showNotification(title, options)
            .catch(error => console.error('Unable to show an Ingofood notification.', error));
    });
}

export async function showWelcomeNotification() {
    if (!('Notification' in window) || !('serviceWorker' in navigator) ||
        Notification.permission !== 'granted') {
        throw new Error('Notification permission and service worker support are required.');
    }

    const registration = await getServiceWorkerRegistration();
    await registration.showNotification('Welcome to Ingofood', {
        body: "Notifications are enabled. You'll receive app updates and offers here.",
        icon: notificationIcon,
        badge: '/assets/food-delivery-rider-badge-96.png',
        requireInteraction: true,
        vibrate: [200, 100, 200],
        data: { url: '/' }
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
    showForegroundMessages(messagingSdk, messaging, registration);

    const auth = authSdk.getAuth(app);
    await auth.authStateReady();
    if (!auth.currentUser) await authSdk.signInAnonymously(auth);

    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const registerSubscription = functionsSdk.httpsCallable(functions, 'registerPushSubscription');
    await registerSubscription({
        token,
        role: await getRole(auth),
        appUpdates: preferences.appUpdates === true,
        marketing: preferences.marketing === true,
        categories: preferences.categories || {},
        quietHours: preferences.quietHours || {}
    });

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
        const registration = await getServiceWorkerRegistration();
        const token = await messagingSdk.getToken(messaging, {
            vapidKey: webPushVapidKey,
            serviceWorkerRegistration: registration
        });
        if (token) {
            const auth = authSdk.getAuth(app);
            await auth.authStateReady();
            if (!auth.currentUser) await authSdk.signInAnonymously(auth);
            const functions = functionsSdk.getFunctions(app, 'africa-south1');
            const unregisterSubscription = functionsSdk.httpsCallable(functions, 'unregisterPushSubscription');
            await unregisterSubscription({ token });
        }
    }

    await messagingSdk.deleteToken(messaging);
}
