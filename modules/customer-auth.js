import { firebaseSdkUrl, getFirebaseApp } from './firebase.js';
import { MAX_IMAGE_UPLOAD_BYTES, prepareImageForUpload } from './image-optimization.js';

let authContextPromise;
let phoneRecoveryConfirmation;
let phoneRecoveryVerifier;

function normalizePhoneForAuth(phoneNumber) {
    if (typeof phoneNumber !== 'string') return '';
    const value = phoneNumber.trim();
    let digits = value.replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (!value.startsWith('+') && digits.startsWith('0')) digits = `256${digits.slice(1)}`;
    else if (!value.startsWith('+') && !digits.startsWith('256')) digits = `256${digits}`;
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : '';
}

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

async function callAppFunction(name, data, requireAuth = false) {
    const [app, functionsSdk] = await Promise.all([
        getFirebaseApp(),
        import(`${firebaseSdkUrl}/firebase-functions.js`)
    ]);
    if (requireAuth) {
        const { auth } = await getAuthContext();
        await auth.authStateReady();
        if (!auth.currentUser) {
            throw new Error('Sign in with an active admin/staff account before opening the dashboard.');
        }
    }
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
    if (window.parent && window.parent !== window) {
        window.parent.dispatchEvent(new Event('ingofood:auth-state-changed'));
    }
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

async function ensureCustomerOrderSession() {
    const { auth, authSdk } = await getAuthContext();
    await auth.authStateReady();
    if (!auth.currentUser) await authSdk.signInAnonymously(auth);
    return { auth, authSdk };
}

export async function quoteCashOnDeliveryOrder(order) {
    await ensureCustomerOrderSession();
    return callAppFunction('quoteCustomerOrder', order);
}

export async function placeCashOnDeliveryOrder(order) {
    await ensureCustomerOrderSession();
    return callAppFunction('createCashOnDeliveryOrder', order);
}

export async function createStaffManualOrder(order) {
    return callAppFunction('createStaffManualOrder', order);
}

export async function createStaffPayoutRequest(payoutRequest) {
    return callAppFunction('createStaffPayoutRequest', payoutRequest);
}

export async function saveAdminPromotion(promotion) {
    return callAppFunction('saveAdminPromotion', promotion);
}

export async function listAdminPromotions() {
    return callAppFunction('listAdminPromotions');
}

export async function getPlatformSettings() {
    return callAppFunction('getPlatformSettings');
}

export async function savePlatformSettings(settings) {
    return callAppFunction('savePlatformSettings', settings);
}

export async function saveMerchantBusinessProfile(profile) {
    return callAppFunction('saveMerchantBusinessProfile', profile);
}

export async function saveMerchantSpecialHours(hours) {
    return callAppFunction('saveMerchantSpecialHours', hours);
}

export async function listMerchantSpecialHours() {
    return callAppFunction('listMerchantSpecialHours');
}

export async function saveMerchantOffer(offer) {
    return callAppFunction('saveMerchantOffer', offer);
}

export async function listMerchantOffers() {
    return callAppFunction('listMerchantOffers');
}

export async function saveAdminCustomerRecord(customer) {
    return callAppFunction('saveAdminCustomerRecord', customer);
}

export async function listAdminCustomerRecords() {
    return callAppFunction('listAdminCustomerRecords');
}

export async function listAdminStaffPayoutRequests() {
    return callAppFunction('listAdminStaffPayoutRequests');
}

export async function recordAdminManualPayout(payout) {
    return callAppFunction('recordAdminManualPayout', payout);
}

export async function reviewStaffPayoutRequest(review) {
    return callAppFunction('reviewStaffPayoutRequest', review);
}

function clearPhoneRecoveryVerifier() {
    phoneRecoveryVerifier?.clear();
    phoneRecoveryVerifier = null;
}

function createPhoneRecoveryVerifier(auth, authSdk) {
    clearPhoneRecoveryVerifier();
    phoneRecoveryVerifier = new authSdk.RecaptchaVerifier(auth, 'phoneRecoveryRecaptcha', {
        size: 'invisible'
    });
    return phoneRecoveryVerifier;
}

export async function sendCustomerPhoneRecoveryCode(phoneNumber, linkCurrentAccount = true) {
    const normalizedPhone = normalizePhoneForAuth(phoneNumber);
    if (!normalizedPhone) throw new Error('Enter a valid phone number with country code.');

    const { auth, authSdk } = await getAuthContext();
    await auth.authStateReady();
    if (linkCurrentAccount && !auth.currentUser) await authSdk.signInAnonymously(auth);
    const currentUser = auth.currentUser;
    if (currentUser?.phoneNumber === normalizedPhone) return { alreadyVerified: true };
    if (linkCurrentAccount && currentUser?.phoneNumber) {
        throw new Error('This account already has a different verified phone number. Sign out before recovering another account.');
    }

    let verifier = createPhoneRecoveryVerifier(auth, authSdk);
    try {
        phoneRecoveryConfirmation = linkCurrentAccount && currentUser
            ? await authSdk.linkWithPhoneNumber(currentUser, normalizedPhone, verifier)
            : await authSdk.signInWithPhoneNumber(auth, normalizedPhone, verifier);
        return { alreadyVerified: false };
    } catch (error) {
        clearPhoneRecoveryVerifier();
        if (error.code === 'auth/credential-already-in-use' && currentUser?.isAnonymous) {
            verifier = createPhoneRecoveryVerifier(auth, authSdk);
            try {
                phoneRecoveryConfirmation = await authSdk.signInWithPhoneNumber(auth, normalizedPhone, verifier);
                return { alreadyVerified: false };
            } catch (fallbackError) {
                clearPhoneRecoveryVerifier();
                if (fallbackError.code === 'auth/operation-not-allowed') {
                    throw new Error('Phone sign-in is disabled. Enable Phone in Firebase Authentication before using order recovery.');
                }
                throw fallbackError;
            }
        }
        if (['auth/credential-already-in-use', 'auth/phone-number-already-exists'].includes(error.code)) {
            throw new Error('This phone number belongs to another account. Sign out, then use phone recovery from the sign-in screen.');
        }
        if (error.code === 'auth/operation-not-allowed') {
            throw new Error('Phone sign-in is disabled. Enable Phone in Firebase Authentication before using order recovery.');
        }
        throw error;
    }
}

export async function confirmCustomerPhoneRecoveryCode(code) {
    if (!phoneRecoveryConfirmation) throw new Error('Request a verification code first.');
    const verificationCode = typeof code === 'string' ? code.trim() : '';
    if (!/^\d{4,8}$/.test(verificationCode)) throw new Error('Enter the verification code from your SMS.');
    try {
        const result = await phoneRecoveryConfirmation.confirm(verificationCode);
        phoneRecoveryConfirmation = null;
        clearPhoneRecoveryVerifier();
        window.dispatchEvent(new Event('ingofood:auth-state-changed'));
        if (window.parent && window.parent !== window) {
            window.parent.dispatchEvent(new Event('ingofood:auth-state-changed'));
        }
        return { phoneNumber: result.user.phoneNumber };
    } catch (error) {
        if (error.code === 'auth/invalid-verification-code') {
            throw new Error('That verification code is incorrect. Check the SMS and try again.');
        }
        throw error;
    }
}

export function cancelCustomerPhoneRecovery() {
    phoneRecoveryConfirmation = null;
    clearPhoneRecoveryVerifier();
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

export async function updateOperationalRider(rider) {
    return callAppFunction('updateOperationalRider', rider, true);
}

export async function getNotificationPreferences() {
    return callAppFunction('getNotificationPreferences');
}

export async function saveNotificationPreferences(preferences) {
    return callAppFunction('saveNotificationPreferences', preferences);
}

export async function testPushNotification() {
    return callAppFunction('testPushNotification');
}

export async function listStaffAccounts() {
    return callAppFunction('listStaffAccounts');
}

export async function listAdminAudit() {
    return callAppFunction('listAdminAudit', undefined, true);
}

export async function getAdminDashboardSummary(range = 7) {
    return callAppFunction('getAdminDashboardSummary', { range }, true);
}

export async function recordConversionEvent(event, details = {}) {
    await ensureCustomerOrderSession();
    return callAppFunction('recordConversionEvent', { event, details });
}

export async function registerRider(profile) {
    return callAppFunction('registerRider', profile);
}

export async function setRiderPlatformStatus(riderUid, status) {
    return callAppFunction('setRiderPlatformStatus', { riderUid, status });
}

export async function listEligibleRiders(address = '') {
    return callAppFunction('listEligibleRiders', { address });
}

export async function requestMerchantRiderPartnership(riderUid) {
    return callAppFunction('requestMerchantRiderPartnership', { riderUid });
}

export async function acceptMerchantRiderPartnership(merchantId) {
    return callAppFunction('acceptMerchantRiderPartnership', { merchantId });
}

export async function approveMerchantRiderPartnership(merchantId, riderUid) {
    return callAppFunction('approveMerchantRiderPartnership', { merchantId, riderUid });
}

export async function listMerchantRiderRelationships() {
    return callAppFunction('listMerchantRiderRelationships');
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

export async function listCustomerDeliveryLocations() {
    const result = await callAppFunction('listCustomerDeliveryLocations');
    if (!Array.isArray(result?.locations)) throw new Error('The delivery location response is invalid.');
    return result.locations;
}

export async function listAdminDeliveryLocations() {
    const result = await callAppFunction('listAdminDeliveryLocations');
    if (!Array.isArray(result?.locations)) throw new Error('The admin delivery location response is invalid.');
    return result.locations;
}

export async function initializeDeliveryLocationDirectory() {
    return callAppFunction('initializeDeliveryLocationDirectory');
}

export async function saveDeliveryLocation(location) {
    const result = await callAppFunction('saveDeliveryLocation', location);
    if (!result?.location?.id) throw new Error('The saved delivery location response is invalid.');
    return result.location;
}

export async function setDeliveryLocationStatus(id, active) {
    return callAppFunction('setDeliveryLocationStatus', { id, active });
}

export async function deleteDeliveryLocation(id) {
    return callAppFunction('deleteDeliveryLocation', { id });
}

export async function listCustomerCategories() {
    const result = await callAppFunction('listCustomerCategories');
    if (!Array.isArray(result?.categories)) throw new Error('The customer category response is invalid.');
    return result.categories;
}

export async function listAdminCategories() {
    const result = await callAppFunction('listAdminCategories');
    if (!Array.isArray(result?.categories)) throw new Error('The admin category response is invalid.');
    return result.categories;
}

export async function initializeCategoryDirectory() {
    return callAppFunction('initializeCategoryDirectory');
}

export async function saveCategory(category) {
    const result = await callAppFunction('saveCategory', category);
    if (!result?.category?.id) throw new Error('The saved category response is invalid.');
    return result.category;
}

export async function setCategoryStatus(id, active) {
    return callAppFunction('setCategoryStatus', { id, active });
}

export async function deleteCategory(id) {
    return callAppFunction('deleteCategory', { id });
}

export async function listAdminMerchantCatalog() {
    const result = await callAppFunction('listAdminMerchantCatalog');
    if (!Array.isArray(result?.merchants)) throw new Error('The business catalog response is invalid.');
    return result.merchants;
}

export async function listAdminMerchantMenu() {
    const result = await callAppFunction('listAdminMerchantMenu');
    if (!Array.isArray(result?.items)) throw new Error('The business menu response is invalid.');
    return result.items;
}

export async function listMerchantMenu() {
    const result = await callAppFunction('listMerchantMenu');
    if (!Array.isArray(result?.items)) throw new Error('The merchant menu response is invalid.');
    return result.items;
}

export async function listAdminGlobalMenuItems() {
    return callAppFunction('listAdminGlobalMenuItems');
}

export async function saveAdminGlobalMenuItem(item) {
    return callAppFunction('saveAdminGlobalMenuItem', item);
}

export async function setAdminGlobalMenuItemStatus(id, active) {
    return callAppFunction('setAdminGlobalMenuItemStatus', { id, active });
}

export async function deleteAdminGlobalMenuItem(id) {
    return callAppFunction('deleteAdminGlobalMenuItem', { id });
}

export async function listMerchantGlobalMenuCatalog() {
    return callAppFunction('listMerchantGlobalMenuCatalog');
}

export async function addMerchantMenuFromGlobalItem(templateId, price, addons = []) {
    return callAppFunction('addMerchantMenuFromGlobalItem', { templateId, price, addons });
}

export async function saveMerchantMenuCategory(name) {
    return callAppFunction('saveMerchantMenuCategory', { name });
}

export async function saveMerchantMenuItem(item) {
    const result = await callAppFunction('saveMerchantMenuItem', item);
    if (!result?.id || !result?.merchantId) throw new Error('The saved menu item response is invalid.');
    return result;
}

export async function setMerchantMenuItemAvailability(merchantId, itemId, inStock) {
    return callAppFunction('setMerchantMenuItemAvailability', { merchantId, itemId, inStock });
}

export async function setMerchantMenuItemApproval(merchantId, itemId, approvalStatus) {
    return callAppFunction('setMerchantMenuItemApproval', { merchantId, itemId, approvalStatus });
}

export async function deleteMerchantMenuItem(merchantId, itemId) {
    return callAppFunction('deleteMerchantMenuItem', { merchantId, itemId });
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

export async function setMerchantApprovalStatus(merchantId, decision) {
    return callAppFunction('setMerchantApprovalStatus', { merchantId, decision });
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

export async function confirmManualPayment(orderId, decision, reference = '') {
    return callAppFunction('confirmManualPayment', { orderId, decision, reference });
}

export async function listAdminOperationalOrders() {
    const result = await callAppFunction('listAdminOperationalOrders');
    if (!Array.isArray(result?.orders)) throw new Error('The live order queue response is invalid.');
    return result.orders;
}

export async function listAdminOrderActionLogs(orderId) {
    const result = await callAppFunction('listAdminOrderActionLogs', { orderId });
    if (!Array.isArray(result?.actions)) throw new Error('The order audit response is invalid.');
    return result.actions;
}

export async function adminOverrideOrder(orderId, action, details = {}) {
    return callAppFunction('adminOverrideOrder', { orderId, action, ...details });
}

export async function listAdminOperationalRiders() {
    const result = await callAppFunction('listAdminOperationalRiders');
    if (!Array.isArray(result?.riders)) throw new Error('The active rider response is invalid.');
    return result.riders;
}

export async function reviewOperationalRider(riderUid, decision) {
    return callAppFunction('reviewOperationalRider', { riderUid, decision });
}

export async function recordRiderKycDocument(document) {
    return callAppFunction('recordRiderKycDocument', document);
}

export async function uploadAdminRiderKycDocument(document) {
    return callAppFunction('uploadAdminRiderKycDocument', document);
}

export async function dispatchOrderToRider(orderId, riderUid, options = {}) {
    return callAppFunction('dispatchOrderToRider', {
        orderId,
        riderUid,
        ...(options.allowOffline === true ? { allowOffline: true } : {})
    });
}

export async function listRiderOperationalOrders() {
    const result = await callAppFunction('listRiderOperationalOrders');
    if (!Array.isArray(result?.orders)) throw new Error('The rider order response is invalid.');
    return result.orders;
}

export async function setRiderAvailability(isOnline, location, useSavedArea = false) {
    return callAppFunction('setRiderAvailability', { isOnline, ...location, useSavedArea });
}

export async function updateRiderServiceArea(serviceArea) {
    return callAppFunction('updateRiderServiceArea', { serviceArea });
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

export async function updateRiderOrderStatus(orderId, status, options = {}) {
    const requestId = options.requestId || globalThis.crypto?.randomUUID?.();
    if (!requestId) throw new Error('This browser cannot create a secure delivery update ID.');
    return callAppFunction('updateRiderOrderStatus', {
        orderId,
        status,
        requestId,
        ...(options.cashAmount === undefined ? {} : { cashAmount: options.cashAmount })
    });
}

export async function reportRiderIncident(incident) {
    return callAppFunction('reportRiderIncident', incident);
}
