const previewHostnames = ['github.dev', 'githubpreview.dev', 'app.github.dev'];
const isPwaPreviewHost = previewHostnames.some(hostname =>
    window.location.hostname === hostname || window.location.hostname.endsWith(`.${hostname}`)
);
const canUsePwa = window.isSecureContext &&
    !isPwaPreviewHost &&
    ('serviceWorker' in navigator);

if (isPwaPreviewHost && 'serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(registrations =>
        Promise.all(registrations.map(registration => registration.unregister()))
    ).catch(() => {});
    if ('caches' in window) {
        caches.keys().then(keys =>
            Promise.all(keys
                .filter(key => key.startsWith('ingofood-pwa-'))
                .map(key => caches.delete(key)))
        ).catch(() => {});
    }
}

if (canUsePwa) {
    const manifest = document.querySelector('link[rel="manifest"]') ||
        document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = `${window.location.origin}/manifest.webmanifest`;
    if (!manifest.isConnected) document.head.appendChild(manifest);
}

if (window.top === window) {
    window.ingofoodInstallPromptEvent = null;
    window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        window.ingofoodInstallPromptEvent = event;
    });
}
