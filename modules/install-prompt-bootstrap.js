if (window.top === window) {
    window.ingofoodInstallPromptEvent = null;
    window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        window.ingofoodInstallPromptEvent = event;
    });
}
