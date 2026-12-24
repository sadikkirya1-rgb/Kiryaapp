# Kiryaapp

## Firebase Analytics

The app initializes Firebase and Firebase Analytics from `modules/firebase.js`. Analytics is enabled when supported by the browser and identifies the site with the `site=ingofood` user property. If Firebase cannot initialize, the app continues without Analytics. This integration does not enable Firebase Authentication, Firestore, or Storage.

## Firebase Hosting

The app is hosted at [ingofood.web.app](https://ingofood.web.app). Deploy updates with `firebase deploy --only hosting`.

## Installable PWA

The root app and role entry pages use `manifest.webmanifest` and `service-worker.js`. Supported browsers show an install prompt; browsers without an install prompt show their manual install steps. The app checks for service-worker updates while open and offers a refresh when one is ready. Increment `CACHE_NAME` in `service-worker.js` when changing the cached app shell so activation removes older app caches. Remote app-update notifications use Firebase Cloud Messaging topics and require the user to opt in. Enable [Anonymous sign-in in Firebase Authentication](https://console.firebase.google.com/project/delivery-app-cfaec/authentication/providers) before subscribing devices. Topic subscriptions are role-specific (`ingofood_role_user`, `ingofood_role_rider`, `ingofood_role_merchant`, `ingofood_role_admin`) plus `ingofood_app_updates`. Marketing campaigns and order-status notifications are not enabled; the app has no authenticated order backend, and no recurring marketing schedule is configured.