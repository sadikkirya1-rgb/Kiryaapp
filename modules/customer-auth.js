import { firebaseSdkUrl, getFirebaseApp } from './firebase.js';
import { MAX_IMAGE_UPLOAD_BYTES, prepareImageForUpload } from './image-optimization.js';

let authContextPromise;

async function getAuthContext() {
    if (!authContextPromise) {
        authContextPromise = Promise.all([
            getFirebaseApp(),
            import(`${firebaseSdkUrl}/firebase-auth.js`)
        ]).then(([app, authSdk]) => ({
            auth: authSdk.getAuth(app),
            authSdk
        }));
    }
    return authContextPromise;
}

async function callAppFunction(name, data) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const callable = functionsSdk.httpsCallable(functions, name);
    const result = await callable(data);
    return result.data;
}

export async function getCurrentCustomer() {
    const user = await getCurrentOrderCustomer();
    return user?.isAnonymous ? null : user;
}

export async function getCurrentOrderCustomer() {
    const { auth } = await getAuthContext();
    await auth.authStateReady();
    return auth.currentUser;
}

export async function getCurrentAppRole(user) {
    if (!user || user.isAnonymous) throw new Error('Sign-in is required.');
    const token = await user.getIdTokenResult(true);
    const role = token.claims.role;
    if (role === undefined) return 'user';
    if (['user', 'merchant', 'rider', 'admin'].includes(role)) return role;
    throw new Error('This account has an unsupported app role.');
}

export async function signInCustomerWithEmail(email, password, rememberMe) {
    const { auth, authSdk } = await getAuthContext();
    await authSdk.setPersistence(
        auth,
        rememberMe ? authSdk.browserLocalPersistence : authSdk.browserSessionPersistence
    );
    const result = await authSdk.signInWithEmailAndPassword(auth, email, password);
    return result.user;
}

export async function createCustomerAccount(email, password, displayName, rememberMe) {
    const { auth, authSdk } = await getAuthContext();
    await authSdk.setPersistence(
        auth,
        rememberMe ? authSdk.browserLocalPersistence : authSdk.browserSessionPersistence
    );
    const result = await authSdk.createUserWithEmailAndPassword(auth, email, password);
    await authSdk.updateProfile(result.user, { displayName });
    return result.user;
}

export async function signInCustomerWithGoogle(rememberMe) {
    const { auth, authSdk } = await getAuthContext();
    await authSdk.setPersistence(
        auth,
        rememberMe ? authSdk.browserLocalPersistence : authSdk.browserSessionPersistence
    );
    const provider = new authSdk.GoogleAuthProvider();
    const result = await authSdk.signInWithPopup(auth, provider);
    return result.user;
}

export async function signOutCurrentUser() {
    const { auth, authSdk } = await getAuthContext();
    await authSdk.signOut(auth);
    window.dispatchEvent(new Event('ingofood:auth-state-changed'));
}

export async function sendCustomerPasswordReset(email) {
    const { auth, authSdk } = await getAuthContext();
    await authSdk.sendPasswordResetEmail(auth, email);
}

export async function sendCurrentUserEmailVerification(user) {
    const { authSdk } = await getAuthContext();
    await authSdk.sendEmailVerification(user);
}

export async function saveCustomerProfile(profile) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const saveProfile = functionsSdk.httpsCallable(functions, 'saveCustomerProfile');
    return saveProfile(profile);
}

export async function getCustomerProfile() {
    const profile = await callAppFunction('getCustomerProfile', {});
    if (!profile.photoPath) return profile;

    const [app, storageSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-storage.js`)
    ]);
    const storage = storageSdk.getStorage(app);
    const photoURL = await storageSdk.getDownloadURL(storageSdk.ref(storage, profile.photoPath));
    return { ...profile, photoURL };
}

export async function uploadCustomerProfilePhoto(file) {
    const user = await getCurrentCustomer();
    if (!user) throw new Error('Sign in to upload a profile picture.');
    if (await getCurrentAppRole(user) !== 'user') {
        throw new Error('Only customer accounts can upload a customer profile picture.');
    }

    const image = await prepareImageForUpload(file);
    if (image.size > MAX_IMAGE_UPLOAD_BYTES) {
        throw new Error('The prepared image exceeds the 1 MB upload limit.');
    }

    const [app, storageSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-storage.js`)
    ]);
    const storage = storageSdk.getStorage(app);
    const photoPath = `customer-profile-photos/${user.uid}/avatar`;
    const photoRef = storageSdk.ref(storage, photoPath);
    const uploaded = await storageSdk.uploadBytes(photoRef, image, { contentType: image.type });
    if (uploaded.metadata.size > MAX_IMAGE_UPLOAD_BYTES) {
        throw new Error('The uploaded image exceeded the 1 MB safety limit.');
    }

    const photoURL = await storageSdk.getDownloadURL(photoRef);
    await callAppFunction('saveCustomerProfile', { photoPath });
    return { photoPath, photoURL, size: uploaded.metadata.size };
}

export async function placeCashOnDeliveryOrder(order) {
    const { auth, authSdk } = await getAuthContext();
    await auth.authStateReady();
    if (!auth.currentUser) await authSdk.signInAnonymously(auth);

    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const placeOrder = functionsSdk.httpsCallable(functions, 'createCashOnDeliveryOrder');
    const result = await placeOrder(order);
    return result.data;
}

export async function listCustomerOrders() {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const listOrders = functionsSdk.httpsCallable(functions, 'listCustomerOrders');
    const result = await listOrders();
    return result.data.orders;
}

export async function createStaffAccount(account) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const createAccount = functionsSdk.httpsCallable(functions, 'createStaffAccount');
    const result = await createAccount(account);
    return result.data;
}

export async function bootstrapFirstAdmin() {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const bootstrap = functionsSdk.httpsCallable(functions, 'bootstrapFirstAdmin');
    const result = await bootstrap();
    return result.data;
}

export async function listCustomerCatalog() {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const listCatalog = functionsSdk.httpsCallable(functions, 'listCustomerCatalog');
    const result = await listCatalog();
    if (!Array.isArray(result.data?.vendors)) throw new Error('The live catalog response is invalid.');
    return result.data.vendors;
}

export async function saveMerchantCatalog(catalog) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const saveCatalog = functionsSdk.httpsCallable(functions, 'saveMerchantCatalog');
    const result = await saveCatalog(catalog);
    return result.data;
}

export async function activateMerchantOrdering(merchantId) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const activate = functionsSdk.httpsCallable(functions, 'activateMerchantOrdering');
    const result = await activate({ merchantId });
    return result.data;
}

export async function listMerchantOrders() {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const listOrders = functionsSdk.httpsCallable(functions, 'listMerchantOrders');
    const result = await listOrders();
    return result.data.orders;
}

export async function updateMerchantOrderStatus(orderId, status) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    const functions = functionsSdk.getFunctions(app, 'africa-south1');
    const updateStatus = functionsSdk.httpsCallable(functions, 'updateMerchantOrderStatus');
    const result = await updateStatus({ orderId, status });
    return result.data;
}

export async function getMerchantOperationalStatus() {
    return callAppFunction('getMerchantOperationalStatus');
}

export async function setMerchantOrderingAvailability(isOpen) {
    return callAppFunction('setMerchantOrderingAvailability', { isOpen });
}

export async function listAdminOperationalOrders() {
    const result = await callAppFunction('listAdminOperationalOrders');
    if (!Array.isArray(result?.orders)) throw new Error('The live order queue response is invalid.');
    return result.orders;
}

export async function listAdminOperationalRiders() {
    const result = await callAppFunction('listAdminOperationalRiders');
    if (!Array.isArray(result?.riders)) throw new Error('The active rider response is invalid.');
    return result.riders;
}

export async function dispatchOrderToRider(orderId, riderUid) {
    return callAppFunction('dispatchOrderToRider', { orderId, riderUid });
}

export async function listRiderOperationalOrders() {
    const result = await callAppFunction('listRiderOperationalOrders');
    if (!Array.isArray(result?.orders)) throw new Error('The rider order response is invalid.');
    return result.orders;
}

export async function setRiderAvailability(isOnline, location) {
    return callAppFunction('setRiderAvailability', { isOnline, ...location });
}

export async function getRiderOperationalStatus() {
    return callAppFunction('getRiderOperationalStatus');
}

export async function updateRiderLocation(location) {
    return callAppFunction('updateRiderLocation', location);
}

export async function respondToRiderOffer(orderId, action, reason = '') {
    return callAppFunction('respondToRiderOffer', { orderId, action, reason });
}

export async function updateRiderOrderStatus(orderId, status) {
    return callAppFunction('updateRiderOrderStatus', { orderId, status });
}
