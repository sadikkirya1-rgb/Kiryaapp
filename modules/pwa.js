const INSTALL_DISMISS_KEY = 'ingofoodInstallDismissedUntil';
const INSTALL_DISMISS_DURATION = 7 * 24 * 60 * 60 * 1000;
const PUSH_DISMISS_KEY = 'ingofoodPushDismissedUntil';
const PUSH_DISABLED_KEY = 'ingofoodPushDisabled';
const PUSH_PREFERENCES_KEY = 'ingofoodPushPreferences';
let deferredInstallPrompt = null;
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
    event.preventDefault();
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

function arePushNotificationsDisabled() {
    try {
        return localStorage.getItem(PUSH_DISABLED_KEY) === 'true';
    } catch (error) {
        console.warn('Unable to read the notification preference.', error);
        return false;
    }
}

function savePushPreferences(preferences) {
    try {
        localStorage.setItem(PUSH_PREFERENCES_KEY, JSON.stringify(preferences));
        localStorage.removeItem(PUSH_DISMISS_KEY);
    } catch (error) {
        console.warn('Unable to save notification preferences.', error);
    }
}

function updatePushDisabledPreference(disabled) {
    try {
        if (disabled) localStorage.setItem(PUSH_DISABLED_KEY, 'true');
        else localStorage.removeItem(PUSH_DISABLED_KEY);
    } catch (error) {
        console.warn('Unable to save the notification preference.', error);
    }
}

function showPushPrompt(force = false, allowDisabled = false) {
    if ((!isAppInstalled() && !force) || !('Notification' in window) || !('PushManager' in window)) return;
    if (Notification.permission === 'denied' || (!force && wasPushPromptDismissed())) return;
    if (arePushNotificationsDisabled() && !allowDisabled) return;
    const preferences = savedPushPreferences || { appUpdates: true, marketing: false };
    pushCard.querySelector('.pwa-push-updates').checked = preferences.appUpdates === true;
    pushCard.querySelector('.pwa-push-marketing').checked = preferences.marketing === true;
    pushCard.querySelector('.pwa-push-enable').textContent = savedPushPreferences
        ? 'Save preferences' : 'Enable notifications';
    pushCard.querySelector('.pwa-push-disable').hidden = !savedPushPreferences;
    pushCard.hidden = false;
}

const pushCard = document.createElement('aside');
pushCard.className = 'pwa-push-card';
pushCard.setAttribute('aria-label', 'Notification preferences');
pushCard.innerHTML = `
    <img src="/assets/ingofood-pwa-192.png" alt="" class="pwa-prompt-logo">
    <div class="pwa-prompt-copy">
        <strong>Ingofood notifications</strong>
        <p>Choose optional app updates and marketing notifications. You can change these choices later.</p>
        <label><input class="pwa-push-updates" type="checkbox" checked> App updates</label>
        <label><input class="pwa-push-marketing" type="checkbox"> Offers and marketing</label>
        <p class="pwa-push-status" role="status" aria-live="polite"></p>
        <div class="pwa-prompt-actions">
            <button type="button" class="pwa-push-enable">Enable notifications</button>
            <button type="button" class="pwa-push-disable" hidden>Turn off</button>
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

if (savedPushPreferences && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    import('./firebase-push.js').then(({ enablePushNotifications }) => {
        return enablePushNotifications(savedPushPreferences);
    }).catch(error => {
        console.error('Unable to refresh the Ingofood push subscription.', error);
    });
    pushCard.hidden = true;
} else if (isAppInstalled()) {
    setTimeout(showPushPrompt, 500);
}

const managePushButton = document.createElement('button');
managePushButton.className = 'pwa-push-manage';
managePushButton.type = 'button';
managePushButton.textContent = arePushNotificationsDisabled() ? 'Enable notifications' : 'Notification settings';
managePushButton.setAttribute('aria-label', 'Manage Ingofood notifications');
managePushButton.hidden = (!savedPushPreferences && !arePushNotificationsDisabled())
    || (typeof Notification !== 'undefined' && Notification.permission === 'denied');
document.body.appendChild(managePushButton);
managePushButton.addEventListener('click', () => showPushPrompt(true, true));

pushCard.querySelector('.pwa-push-dismiss').addEventListener('click', () => {
    if (!savedPushPreferences) {
        try {
            localStorage.setItem(PUSH_DISMISS_KEY, String(Date.now() + INSTALL_DISMISS_DURATION));
        } catch (error) {
            console.warn('Unable to save the notification prompt preference.', error);
        }
    }
    pushCard.hidden = true;
});

pushCard.querySelector('.pwa-push-enable').addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = pushCard.querySelector('.pwa-push-status');
    const preferences = {
        appUpdates: pushCard.querySelector('.pwa-push-updates').checked,
        marketing: pushCard.querySelector('.pwa-push-marketing').checked
    };
    if (!preferences.appUpdates && !preferences.marketing) {
        status.textContent = 'Choose at least one notification type to continue.';
        return;
    }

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

        const { enablePushNotifications } = await import('./firebase-push.js');
        await enablePushNotifications(preferences);
        savePushPreferences(preferences);
        savedPushPreferences = preferences;
        updatePushDisabledPreference(false);
        managePushButton.textContent = 'Notification settings';
        managePushButton.hidden = false;
        status.textContent = 'Your notification preferences are saved.';
        pushCard.hidden = true;
    } catch (error) {
        console.error('Unable to enable Ingofood notifications.', error);
        status.textContent = 'Could not enable notifications. Check your connection and try again.';
    } finally {
        button.disabled = false;
    }
});

pushCard.querySelector('.pwa-push-disable').addEventListener('click', async event => {
    const button = event.currentTarget;
    const status = pushCard.querySelector('.pwa-push-status');
    button.disabled = true;
    status.textContent = 'Turning off notifications…';
    try {
        const { disablePushNotifications } = await import('./firebase-push.js');
        await disablePushNotifications();
        savedPushPreferences = null;
        try {
            localStorage.removeItem(PUSH_PREFERENCES_KEY);
        } catch (error) {
            console.warn('Unable to clear saved notification preferences.', error);
        }
        updatePushDisabledPreference(true);
        managePushButton.textContent = 'Enable notifications';
        managePushButton.hidden = false;
        pushCard.hidden = true;
    } catch (error) {
        console.error('Unable to turn off Ingofood notifications.', error);
        status.textContent = 'Could not turn off notifications. Try again or change your browser settings.';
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

if ('serviceWorker' in navigator) {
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

    window.addEventListener('load', async () => {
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
    }, { once: true });
}
