const firebaseConfig = {
    apiKey: 'AIzaSyCvI8aNnuiU-gXiNDYoK-hyk04gDQWj7Ag',
    authDomain: 'delivery-app-cfaec.firebaseapp.com',
    projectId: 'delivery-app-cfaec',
    storageBucket: 'delivery-app-cfaec.firebasestorage.app',
    messagingSenderId: '921731701372',
    appId: '1:921731701372:web:c55bf968964054f83987f9',
    measurementId: 'G-H5M4FTV4KL'
};

const firebaseSdkUrl = 'https://www.gstatic.com/firebasejs/11.10.0';
let firebaseAppPromise;

export function getFirebaseApp() {
    if (!firebaseAppPromise) {
        firebaseAppPromise = import(`${firebaseSdkUrl}/firebase-app.js`).then(firebaseAppSdk => {
            return firebaseAppSdk.getApps().length
                ? firebaseAppSdk.getApp()
                : firebaseAppSdk.initializeApp(firebaseConfig);
        });
    }
    return firebaseAppPromise;
}

export async function initializeFirebase() {
    const app = await getFirebaseApp();
    const analyticsSdk = await import(`${firebaseSdkUrl}/firebase-analytics.js`);

    if (!await analyticsSdk.isSupported()) {
        console.info('Firebase Analytics is not supported in this browser.');
        return;
    }

    const analytics = analyticsSdk.getAnalytics(app);
    analyticsSdk.setUserProperties(analytics, { site: 'ingofood' });
}

export { firebaseSdkUrl };
