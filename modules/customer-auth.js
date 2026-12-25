import { firebaseSdkUrl, getFirebaseApp } from './firebase.js';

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

export async function getCurrentCustomer() {
    const { auth, authSdk } = await getAuthContext();
    await auth.authStateReady();
    return auth.currentUser?.isAnonymous ? null : auth.currentUser;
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
}

export async function sendCustomerPasswordReset(email) {
    const { auth, authSdk } = await getAuthContext();
    await authSdk.sendPasswordResetEmail(auth, email);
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

export async function placeCashOnDeliveryOrder(order) {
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
