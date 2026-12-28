const INSTALL_DISMISS_KEY = 'ingofoodInstallDismissedUntil';
const INSTALL_DISMISS_DURATION = 7 * 24 * 60 * 60 * 1000;
const PUSH_DISMISS_KEY = 'ingofoodPushDismissedUntil';
const PUSH_DISABLED_KEY = 'ingofoodPushDisabled';
const PUSH_PREFERENCES_KEY = 'ingofoodPushPreferences';
const PUSH_WELCOME_SHOWN_KEY = 'ingofoodPushWelcomeShown';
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
    setTimeout(showPushPrompt, 500);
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
