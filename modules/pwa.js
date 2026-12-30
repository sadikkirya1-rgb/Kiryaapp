const INSTALL_DISMISS_KEY = 'ingofoodInstallDismissedUntil';
const INSTALL_DISMISS_DURATION = 7 * 24 * 60 * 60 * 1000;
const PUSH_DISMISS_KEY = 'ingofoodPushDismissedUntil';
const PUSH_DISABLED_KEY = 'ingofoodPushDisabled';
const PUSH_PREFERENCES_KEY = 'ingofoodPushPreferences';
const PUSH_WELCOME_SHOWN_KEY = 'ingofoodPushWelcomeShown';
const notificationCategoryConfig = {
    user: [
        ['customerOrders', 'Order and delivery updates'],
        ['promotions', 'Offers and promotions'],
        ['appUpdates', 'App updates']
    ],
    merchant: [
        ['merchantOrders', 'New orders and cancellations'],
        ['riderUpdates', 'Rider accepted/picked up/completed'],
        ['merchantAlerts', 'Store and payment alerts'],
        ['appUpdates', 'App updates']
    ],
    rider: [
        ['riderOffers', 'New delivery offers'],
        ['riderVerification', 'Verification status'],
        ['riderAlerts', 'Admin alerts and incidents'],
        ['appUpdates', 'App updates']
    ],
    admin: [
        ['adminIncidents', 'Rider incidents and SOS'],
        ['adminPayouts', 'Payout requests'],
        ['adminVerification', 'Rider/merchant verification'],
        ['adminAlerts', 'System and order alerts'],
        ['appUpdates', 'App updates']
    ]
};
let deferredInstallPrompt = window.ingofoodInstallPromptEvent || null;
let installInstructionsShown = false;

function isAppInstalled() {
    return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

function wasInstallPromptDismissed() {
    try {
        return Number(localStorage.getItem(INSTALL_DISMISS_KEY)) > Date.now();
    } catch (error) {
        console.warn('Unable to read the install prompt preference.', error);
        return false;
    }
}

function dismissInstallPrompt() {
    try {
        localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now() + INSTALL_DISMISS_DURATION));
    } catch (error) {
        console.warn('Unable to save the install prompt preference.', error);
    }
}

const installCard = document.createElement('aside');
installCard.className = 'pwa-prompt-card';
installCard.setAttribute('aria-label', 'Install Ingofood');
installCard.innerHTML = `
    <img src="/assets/Food%20Courier.svg" alt="" class="pwa-prompt-logo">
    <div class="pwa-prompt-copy">
        <strong>Install Ingofood</strong>
        <p id="pwaInstallHelp">Add the app for quicker access.</p>
        <div class="pwa-prompt-actions">
            <button type="button" class="pwa-prompt-install">Install app</button>
            <button type="button" class="pwa-prompt-dismiss">Cancel</button>
        </div>
    </div>
`;
installCard.hidden = true;
document.body.appendChild(installCard);

function showInstallCard() {
    if (isAppInstalled() || wasInstallPromptDismissed()) return;
    installCard.hidden = false;
}

installCard.querySelector('.pwa-prompt-dismiss').addEventListener('click', () => {
    dismissInstallPrompt();
    installCard.hidden = true;
});

installCard.querySelector('.pwa-prompt-install').addEventListener('click', async event => {
    const help = installCard.querySelector('#pwaInstallHelp');
    const installButton = event.currentTarget;
    if (!deferredInstallPrompt) {
        if (installInstructionsShown) {
            installCard.hidden = true;
            return;
        }
        const isAppleMobile = /iphone|ipad|ipod/i.test(navigator.userAgent);
        help.textContent = isAppleMobile
            ? 'Tap Share, then choose “Add to Home Screen”.'
            : 'Open your browser menu and choose “Install app” or “Add to Home Screen”.';
        installInstructionsShown = true;
        installButton.textContent = 'Close';
        return;
    }

    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    window.ingofoodInstallPromptEvent = null;
    try {
        await prompt.prompt();
        const choice = await prompt.userChoice;
        if (choice.outcome === 'accepted') {
            installCard.hidden = true;
        } else {
            dismissInstallPrompt();
            installCard.hidden = true;
        }
    } catch (error) {
        console.error('Unable to open the app install prompt.', error);
    }
});

window.addEventListener('beforeinstallprompt', event => {
    deferredInstallPrompt = event;
    installInstructionsShown = false;
    installCard.querySelector('.pwa-prompt-install').textContent = 'Install app';
    showInstallCard();
});

window.addEventListener('appinstalled', () => {
    installCard.hidden = true;
    try {
        localStorage.removeItem(INSTALL_DISMISS_KEY);
    } catch (error) {
        console.warn('Unable to reset the install prompt preference.', error);
    }
    showPushPrompt(true);
});

if (!isAppInstalled()) setTimeout(showInstallCard, 7000);

function wasPushPromptDismissed() {
    try {
        return Number(localStorage.getItem(PUSH_DISMISS_KEY)) > Date.now();
    } catch (error) {
        console.warn('Unable to read the notification prompt preference.', error);
        return false;
    }
}

function savePushPreferences(preferences) {
    try {
        localStorage.setItem(PUSH_PREFERENCES_KEY, JSON.stringify(preferences));
        localStorage.removeItem(PUSH_DISMISS_KEY);
        localStorage.removeItem(PUSH_DISABLED_KEY);
    } catch (error) {
        console.warn('Unable to save notification preferences.', error);
    }
}

function wasPushWelcomeShown() {
    try {
        return localStorage.getItem(PUSH_WELCOME_SHOWN_KEY) === 'true';
    } catch (error) {
        console.warn('Unable to read the notification welcome state.', error);
        return false;
    }
}

function savePushWelcomeShown() {
    try {
        localStorage.setItem(PUSH_WELCOME_SHOWN_KEY, 'true');
    } catch (error) {
        console.warn('Unable to save the notification welcome state.', error);
    }
}

function showPushPrompt(force = false) {
    if (!('Notification' in window) || !('PushManager' in window)) return;
    if (Notification.permission === 'denied' || (!force && wasPushPromptDismissed())) return;
    if (savedPushPreferences?.appUpdates === true && savedPushPreferences?.marketing === true &&
        Notification.permission === 'granted') return;
    pushCard.hidden = false;
}

const pushCard = document.createElement('aside');
pushCard.className = 'pwa-push-card';
pushCard.setAttribute('aria-label', 'Notification preferences');
pushCard.innerHTML = `
    <img src="/assets/ingofood-pwa-192.png" alt="" class="pwa-prompt-logo">
    <div class="pwa-prompt-copy">
        <strong>Ingofood notifications</strong>
        <p>Enable notifications for app updates, offers, and marketing.</p>
        <p class="pwa-push-status" role="status" aria-live="polite"></p>
        <div class="pwa-prompt-actions">
            <button type="button" class="pwa-push-enable">Enable notifications</button>
            <button type="button" class="pwa-push-dismiss">Not now</button>
        </div>
    </div>
`;
pushCard.hidden = true;
document.body.appendChild(pushCard);

let savedPushPreferences = (() => {
    try {
        return JSON.parse(localStorage.getItem(PUSH_PREFERENCES_KEY) || 'null');
    } catch (error) {
        console.warn('Unable to read saved notification preferences.', error);
        return null;
    }
})();

let pushSyncRunning = false;
let pushSyncRequested = false;

async function refreshSavedPushSubscription() {
    if (savedPushPreferences?.appUpdates !== true || savedPushPreferences?.marketing !== true ||
        typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (pushSyncRunning) {
        pushSyncRequested = true;
        return;
    }

    pushSyncRunning = true;
    do {
        pushSyncRequested = false;
        try {
            const { enablePushNotifications, showWelcomeNotification } = await import('./firebase-push.js');
            if (!wasPushWelcomeShown()) {
                await showWelcomeNotification();
                savePushWelcomeShown();
            }
            await enablePushNotifications(savedPushPreferences);
            pushCard.hidden = true;
        } catch (error) {
            console.error('Unable to refresh the Ingofood push subscription.', error);
            pushCard.querySelector('.pwa-push-status').textContent =
                `Push setup failed: ${error.message}`;
            pushCard.hidden = false;
        }
    } while (pushSyncRequested);
    pushSyncRunning = false;
}

window.addEventListener('ingofood:auth-state-changed', refreshSavedPushSubscription);

if (savedPushPreferences?.appUpdates === true && savedPushPreferences?.marketing === true &&
    typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    pushCard.hidden = true;
    refreshSavedPushSubscription();
} else {
    window.addEventListener('ingofood:auth-state-changed', () => {
        setTimeout(showPushPrompt, 800);
    }, { once: true });
}

pushCard.querySelector('.pwa-push-dismiss').addEventListener('click', () => {
    try {
        localStorage.setItem(PUSH_DISMISS_KEY, String(Date.now() + INSTALL_DISMISS_DURATION));
    } catch (error) {
        console.warn('Unable to save the notification prompt preference.', error);
    }
    pushCard.hidden = true;
});

pushCard.querySelector('.pwa-push-enable').addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = pushCard.querySelector('.pwa-push-status');
    const preferences = {
        appUpdates: true,
        marketing: true
    };
    let welcomeNotificationShown = wasPushWelcomeShown();

    button.disabled = true;
    status.textContent = 'Requesting permission…';
    try {
        const permission = Notification.permission === 'default'
            ? await Notification.requestPermission()
            : Notification.permission;
        if (permission !== 'granted') {
            status.textContent = 'Notifications were not enabled.';
            if (permission === 'denied') pushCard.hidden = true;
            return;
        }

        const { enablePushNotifications, showWelcomeNotification } = await import('./firebase-push.js');
        if (!welcomeNotificationShown) {
            await showWelcomeNotification();
            welcomeNotificationShown = true;
            savePushWelcomeShown();
        }
        await enablePushNotifications(preferences);
        savePushPreferences(preferences);
        savedPushPreferences = preferences;
        status.textContent = 'Your notification preferences are saved.';
        pushCard.hidden = true;
    } catch (error) {
        console.error('Unable to enable Ingofood notifications.', error);
        status.textContent = welcomeNotificationShown
            ? `Welcome notification shown, but push setup failed: ${error.message}`
            : `Could not show the welcome notification: ${error.message}`;
    } finally {
        button.disabled = false;
    }
});

const notificationSettingsCard = document.createElement('aside');
notificationSettingsCard.className = 'pwa-notification-settings';
notificationSettingsCard.setAttribute('aria-label', 'Notification settings');
notificationSettingsCard.hidden = true;
notificationSettingsCard.innerHTML = `
    <div class="pwa-notification-settings-header">
        <div><strong>Notification settings</strong><small id="pwaNotificationRole">Loading role…</small></div>
        <button type="button" class="pwa-notification-close" aria-label="Close notification settings">×</button>
    </div>
    <p id="pwaNotificationPermission" class="pwa-notification-permission" role="status" aria-live="polite"></p>
    <div id="pwaNotificationCategories" class="pwa-notification-categories"></div>
    <div class="pwa-notification-quiet">
        <label><input id="pwaQuietEnabled" type="checkbox"> Quiet hours</label>
        <div><label>From <input id="pwaQuietStart" type="time" value="22:00"></label><label>To <input id="pwaQuietEnd" type="time" value="07:00"></label></div>
        <small>Urgent rider SOS/admin incident alerts bypass quiet hours.</small>
    </div>
    <div class="pwa-notification-actions">
        <button type="button" class="pwa-notification-test">Send test notification</button>
        <button type="button" class="pwa-notification-save">Save settings</button>
    </div>
    <p id="pwaNotificationStatus" role="status" aria-live="polite"></p>
`;
document.body.appendChild(notificationSettingsCard);

async function getNotificationRole() {
    try {
        const [{ getFirebaseApp }, authSdk] = await Promise.all([
            import('./firebase.js'),
            import(`${window.firebaseSdkUrl || 'https://www.gstatic.com/firebasejs/12.7.0'}/firebase-auth.js`)
        ]);
        const app = await getFirebaseApp();
        const auth = authSdk.getAuth(app);
        await auth.authStateReady();
        const user = auth.currentUser;
        if (!user || user.isAnonymous) return 'user';
        const token = await user.getIdTokenResult();
        return ['user', 'rider', 'merchant', 'admin'].includes(token.claims.role)
            ? token.claims.role
            : 'user';
    } catch (error) {
        console.warn('Unable to determine notification role.', error);
        return 'user';
    }
}

function notificationPermissionText() {
    if (typeof Notification === 'undefined') return 'Unsupported: this browser does not support notifications.';
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        return 'Unsupported: this browser does not provide PWA push support.';
    }
    if (Notification.permission === 'granted') return 'Permission granted. Push setup can be enabled.';
    if (Notification.permission === 'denied') {
        return 'Permission blocked. Enable notifications in browser/site settings.';
    }
    return 'Permission not requested. Use Enable notifications to request it.';
}

async function openNotificationSettings() {
    const role = await getNotificationRole();
    const categories = notificationCategoryConfig[role] || notificationCategoryConfig.user;
    document.getElementById('pwaNotificationRole').textContent =
        `${role === 'user' ? 'Customer' : role.charAt(0).toUpperCase() + role.slice(1)} app`;
    document.getElementById('pwaNotificationPermission').textContent = notificationPermissionText();
    document.getElementById('pwaNotificationCategories').innerHTML = categories.map(([key, label]) => `
        <label><input type="checkbox" data-notification-category="${key}" checked><span>${label}</span></label>
    `).join('');
    try {
        const { getNotificationPreferences } = await import('./customer-auth.js');
        const result = await getNotificationPreferences();
        const preferences = result?.preferences || {};
        for (const input of notificationSettingsCard.querySelectorAll('[data-notification-category]')) {
            input.checked = preferences.categories?.[input.dataset.notificationCategory] !== false;
        }
        document.getElementById('pwaQuietEnabled').checked = preferences.quietHours?.enabled === true;
        document.getElementById('pwaQuietStart').value = preferences.quietHours?.start || '22:00';
        document.getElementById('pwaQuietEnd').value = preferences.quietHours?.end || '07:00';
    } catch (error) {
        console.warn('Unable to load notification preferences.', error);
        document.getElementById('pwaNotificationStatus').textContent =
            'Preferences could not be loaded. Default settings are shown.';
    }
    notificationSettingsCard.hidden = false;
}

notificationSettingsCard.querySelector('.pwa-notification-close').addEventListener('click', () => {
    notificationSettingsCard.hidden = true;
});

notificationSettingsCard.querySelector('.pwa-notification-save').addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = document.getElementById('pwaNotificationStatus');
    const categories = Object.fromEntries([...notificationSettingsCard.querySelectorAll('[data-notification-category]')]
        .map(input => [input.dataset.notificationCategory, input.checked]));
    const quietHours = {
        enabled: document.getElementById('pwaQuietEnabled').checked,
        start: document.getElementById('pwaQuietStart').value,
        end: document.getElementById('pwaQuietEnd').value
    };
    button.disabled = true;
    status.textContent = 'Saving notification settings…';
    try {
        const { saveNotificationPreferences } = await import('./customer-auth.js');
        await saveNotificationPreferences({ categories, quietHours });
        savePushPreferences({
            appUpdates: categories.appUpdates !== false,
            marketing: categories.promotions !== false,
            categories,
            quietHours
        });
        savedPushPreferences = {
            appUpdates: categories.appUpdates !== false,
            marketing: categories.promotions !== false,
            categories,
            quietHours
        };
        status.textContent = 'Notification settings saved.';
    } catch (error) {
        console.error('Unable to save notification settings.', error);
        status.textContent = error.message || 'Notification settings could not be saved.';
    } finally {
        button.disabled = false;
    }
});

notificationSettingsCard.querySelector('.pwa-notification-test').addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = document.getElementById('pwaNotificationStatus');
    button.disabled = true;
    status.textContent = 'Sending test notification…';
    try {
        const { testPushNotification } = await import('./customer-auth.js');
        const result = await testPushNotification();
        status.textContent = `Test sent: ${result.successCount} success, ${result.failureCount} failed.`;
    } catch (error) {
        console.error('Unable to send test notification.', error);
        status.textContent = error.message || 'Test notification could not be sent.';
    } finally {
        button.disabled = false;
    }
});

pushCard.querySelector('.pwa-push-enable').insertAdjacentHTML('afterend',
    '<button type="button" class="pwa-push-settings">Notification settings</button>');
pushCard.querySelector('.pwa-push-settings').addEventListener('click', openNotificationSettings);

const notificationSettingsLauncher = document.createElement('button');
notificationSettingsLauncher.type = 'button';
notificationSettingsLauncher.className = 'pwa-notification-launcher';
notificationSettingsLauncher.textContent = '🔔';
notificationSettingsLauncher.setAttribute('aria-label', 'Open notification settings');
notificationSettingsLauncher.title = 'Notification settings';
function syncNotificationLauncherRole() {
    const hash = (window.location.hash || '').replace('#', '').split('?')[0].trim().toLowerCase();
    notificationSettingsLauncher.dataset.appRole = ['user', 'merchant', 'rider', 'admin'].includes(hash)
        ? hash
        : 'user';
    placeNotificationLauncher(notificationSettingsLauncher.dataset.appRole);
}
syncNotificationLauncherRole();
window.addEventListener('hashchange', syncNotificationLauncherRole);
window.addEventListener('resize', syncNotificationLauncherRole);
window.addEventListener('ingofood:auth-state-changed', syncNotificationLauncherRole);
notificationSettingsLauncher.addEventListener('click', openNotificationSettings);

function ensureCustomerDesktopRail() {
    let rail = document.getElementById('pwaCustomerDesktopNav');
    if (rail) return rail;
    rail = document.createElement('aside');
    rail.id = 'pwaCustomerDesktopNav';
    rail.className = 'pwa-desktop-left-nav';
    rail.setAttribute('aria-label', 'Customer desktop navigation');
    rail.innerHTML = '<span class="pwa-desktop-left-nav-label">INGOFOOD</span>';
    document.body.appendChild(rail);
    return rail;
}

function placeNotificationLauncher(role) {
    const mobile = window.matchMedia('(max-width:1023px)').matches;
    let target;
    if (mobile) {
        target = role === 'user' ? document.getElementById('customerBottomNav')
            : role === 'merchant' ? document.getElementById('merchantMobileBottomNav')
                : role === 'rider' ? document.getElementById('riderPortalNavigation')
                    : document.getElementById('adminMobileBottomNav');
    } else {
        target = role === 'user' ? document.getElementById('customerBottomNav')
            : role === 'merchant' ? document.querySelector('.merchant-side-nav')
                : role === 'rider' ? document.getElementById('riderPortalNavigation')
                    : document.getElementById('adminSidebarNav');
    }
    if (!target) {
        window.setTimeout(() => placeNotificationLauncher(role), 250);
        return;
    }
    target.appendChild(notificationSettingsLauncher);
    notificationSettingsLauncher.classList.toggle('is-nav-placement', target !== document.body);
}

const updateCard = document.createElement('aside');
updateCard.className = 'pwa-update-card';
updateCard.setAttribute('role', 'status');
updateCard.textContent = 'Installing the latest Ingofood update…';
updateCard.hidden = true;
document.body.appendChild(updateCard);

const previewHostnames = ['github.dev', 'githubpreview.dev', 'app.github.dev'];
const isPwaPreviewHost = previewHostnames.some(hostname =>
    window.location.hostname === hostname || window.location.hostname.endsWith(`.${hostname}`)
);

if ('serviceWorker' in navigator && window.isSecureContext && !isPwaPreviewHost) {
    let hadController = Boolean(navigator.serviceWorker.controller);
    let reloadingForUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !reloadingForUpdate) {
            reloadingForUpdate = true;
            updateCard.hidden = false;
            window.location.reload();
        }
        hadController = true;
    });

    const registerServiceWorker = async () => {
        try {
            const registration = await navigator.serviceWorker.register('/service-worker.js', {
                scope: '/',
                updateViaCache: 'none'
            });
            const checkForUpdate = () => registration.update().catch(error => {
                console.warn('Unable to check for an app update.', error);
            });
            await checkForUpdate();
            window.addEventListener('focus', checkForUpdate);
            setInterval(checkForUpdate, 60 * 1000);
        } catch (error) {
            console.error('Unable to register the Ingofood service worker.', error);
        }
    };

    registerServiceWorker();
}
