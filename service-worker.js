const CACHE_PREFIX = 'ingofood-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}v1.1.28`;
const isPreviewOrigin = ['github.dev', 'githubpreview.dev', 'app.github.dev'].some(hostname =>
    self.location.hostname === hostname || self.location.hostname.endsWith(`.${hostname}`)
);

if (isPreviewOrigin) {
    self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
    self.addEventListener('activate', event => event.waitUntil((async () => {
        await Promise.all((await caches.keys())
            .filter(cacheName => cacheName.startsWith(CACHE_PREFIX))
            .map(cacheName => caches.delete(cacheName)));
        await self.registration.unregister();
        await self.clients.claim();
    })()));
}

const APP_SHELL = [
    '/',
    '/index.html',
    '/style.css',
    '/script.js',
    '/modules/install-prompt-bootstrap.js',
    '/assets/food-delivery-rider-badge-96.png',
    '/assets/ingofood-pwa-192.png',
    '/assets/ingofood-pwa-512.png'
];

function getSafeNotificationPath(value) {
    try {
        const target = new URL(typeof value === 'string' ? value : '/', self.location.origin);
        return target.origin === self.location.origin
            ? `${target.pathname}${target.search}${target.hash}`
            : '/';
    } catch (error) {
        console.warn('Invalid notification destination; opening the app home page.', error);
        return '/';
    }
}

self.addEventListener('install', event => {
    self.skipWaiting();
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames
            .filter(cacheName => cacheName.startsWith(CACHE_PREFIX) && cacheName !== CACHE_NAME)
            .map(cacheName => caches.delete(cacheName)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    if (isPreviewOrigin) return;
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (!['document', 'script', 'style', 'image', 'font'].includes(request.destination)) return;

    event.respondWith((async () => {
        let response;
        try {
            response = await fetch(request);
        } catch {
            const cachedResponse = await caches.match(request);
            if (cachedResponse) return cachedResponse;
            if (request.mode === 'navigate') {
                const cachedHome = await caches.match('/');
                if (cachedHome) return cachedHome;
            }
            return new Response('You are offline. Reconnect and try again.', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' }
            });
        }

        if (response.ok) {
            try {
                const cache = await caches.open(CACHE_NAME);
                await cache.put(request, response.clone());
            } catch (error) {
                console.warn('Unable to update the offline app cache.', error);
            }
        }

        return response;
    })());
});

self.addEventListener('push', event => {
    if (!event.data) return;

    let payload;
    try {
        payload = event.data.json();
    } catch (error) {
        console.error('Unable to parse an incoming push message.', error);
        return;
    }

    const notification = payload.notification || {};
    const data = payload.data || {};
    event.waitUntil(self.registration.showNotification(
        notification.title || data.title || 'Ingofood',
        {
            body: notification.body || data.body || '',
            icon: '/assets/ingofood-pwa-512.png',
            badge: '/assets/food-delivery-rider-badge-96.png',
            requireInteraction: true,
            vibrate: [200, 100, 200],
            data: { url: getSafeNotificationPath(data.url || notification.url) }
        }
    ));
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    const targetUrl = new URL(
        getSafeNotificationPath(event.notification.data?.url),
        self.location.origin
    ).href;
    event.waitUntil(self.clients.openWindow(targetUrl));
});
