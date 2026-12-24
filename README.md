# Kiryaapp

## Firebase Analytics

The app initializes Firebase and Firebase Analytics from `modules/firebase.js`. Analytics is enabled when supported by the browser and identifies the site with the `site=ingofood` user property. If Firebase cannot initialize, the app continues without Analytics. This integration does not enable Firebase Authentication, Firestore, or Storage.

## Firebase Hosting

The app is hosted at [ingofood.web.app](https://ingofood.web.app). Deploy updates with `firebase deploy --only hosting`.

## Installable PWA

The root app and role entry pages use `manifest.webmanifest` and the shared `service-worker.js`. The current app version is `1.0.3`, shown on the splash and profile screens and kept in sync with the service-worker cache name. Supported browsers show an install prompt; browsers without an install prompt show their manual install steps. The app checks for service-worker updates while open and reloads automatically when a new worker takes control. Increment the app version and `CACHE_NAME` together when releasing an app update so activation removes older app caches. App-update and marketing notifications require user consent; one Enable notifications action opts in to both categories. Anonymous Firebase Authentication lets guests subscribe without creating an account. Enable [Anonymous sign-in in Firebase Authentication](https://console.firebase.google.com/project/delivery-app-cfaec/authentication/providers) before subscribing devices. Topic subscriptions are role-specific (`ingofood_role_user`, `ingofood_role_rider`, `ingofood_role_merchant`, `ingofood_role_admin`), plus `ingofood_app_updates` and the explicitly opted-in `ingofood_marketing`. No recurring marketing schedule or order-status notification is configured.