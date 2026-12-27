# Kiryaapp

## Firebase Analytics

The app initializes Firebase and Firebase Analytics from `modules/firebase.js`. Analytics is enabled when supported by the browser and identifies the site with the `site=ingofood` user property. If Firebase cannot initialize, the app continues without Analytics. This integration does not enable Firebase Authentication, Firestore, or Storage.

## Firebase Hosting

The app is hosted at [ingofood.web.app](https://ingofood.web.app). Deploy updates with `firebase deploy --only hosting`.

## Customer profile photos

Customer profile pictures are optimized in the browser before upload and are limited to 1,000,000 bytes. Firebase Storage rules independently enforce the same size limit and restrict access to the signed-in customer’s own image.

## Installable PWA

The root app and role entry pages use `manifest.webmanifest` and the shared `service-worker.js`. The current app version is `1.1.5`, shown on the splash and profile screens and kept in sync with the service-worker cache name. Supported browsers show an install prompt; browsers without an install prompt show their manual install steps. The app checks for service-worker updates while open and reloads automatically when a new worker takes control. On each release, update the package version, `application-version` metadata, displayed version labels, and `CACHE_NAME`. Activation deletes older `ingofood-pwa-*` Cache Storage entries and claims clients; Firebase Hosting also serves files with `no-store` cache headers. This clears the app's managed caches, not browser-wide caches or caches owned by other apps. Clients update when they next connect and check for the new service worker. App-update and marketing notifications require user consent. Anonymous Firebase Authentication lets customers place cash-on-delivery orders without creating an account and lets guests subscribe to notifications. Guest orders require a name, phone number, and delivery address; order history stays tied to the guest's anonymous account in that browser profile. Enable [Anonymous sign-in in Firebase Authentication](https://console.firebase.google.com/project/delivery-app-cfaec/authentication/providers) before using guest checkout or device subscriptions. Topic subscriptions are role-specific (`ingofood_role_user`, `ingofood_role_rider`, `ingofood_role_merchant`, `ingofood_role_admin`), plus `ingofood_app_updates` and the explicitly opted-in `ingofood_marketing`. The scheduled Firebase function publishes one of 50 Mbale-focused menu promotions hourly; prices are sample USh amounts and should be confirmed by participating restaurants. It also checks the live app version for update notifications.