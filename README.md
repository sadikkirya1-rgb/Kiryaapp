# Kiryaapp

## Firebase Analytics

The app initializes Firebase and Firebase Analytics from `modules/firebase.js`. Analytics is enabled when supported by the browser and identifies the site with the `site=ingofood` user property. If Firebase cannot initialize, the app continues without Analytics. Production catalog, account, and order flows use Firebase Authentication and Cloud Functions backed by Firestore; customer profile photos use Firebase Storage.

## Firebase Hosting

The app is hosted at [ingofood.web.app](https://ingofood.web.app). Deploy updates with `firebase deploy --only hosting`.

## Customer profile photos

Customer profile pictures are optimized in the browser before upload and are limited to 1,000,000 bytes. Firebase Storage rules independently enforce the same size limit and restrict access to the signed-in customer’s own image.

## Installable PWA

The root app and role entry pages use `manifest.webmanifest` and the shared `service-worker.js`. The current app version is `1.1.11`, shown on the splash and profile screens and kept in sync with the service-worker cache name. Supported browsers show an install prompt; browsers without an install prompt show their manual install steps. The app checks for service-worker updates while open and reloads automatically when a new worker takes control. On each release, update the package version, `application-version` metadata, displayed version labels, and `CACHE_NAME`. Activation deletes older `ingofood-pwa-*` Cache Storage entries and claims clients; Firebase Hosting also serves files with `no-store` cache headers. This clears the app's managed caches, not browser-wide caches or caches owned by other apps. Clients update when they next connect and check for the new service worker. App-update and marketing notifications require user consent. Anonymous Firebase Authentication lets customers place cash-on-delivery orders without creating an account and lets guests subscribe to notifications. Guest orders require a name, phone number, and delivery address. Order history remains tied to the anonymous account in that browser until the customer links a verified phone number for recovery across devices. Enable [Anonymous sign-in in Firebase Authentication](https://console.firebase.google.com/project/delivery-app-cfaec/authentication/providers) before using guest checkout or device subscriptions. Topic subscriptions are role-specific (`ingofood_role_user`, `ingofood_role_rider`, `ingofood_role_merchant`, `ingofood_role_admin`), plus `ingofood_app_updates` and the explicitly opted-in `ingofood_marketing`. The scheduled Firebase function only checks the live app version for update notifications; it does not seed businesses, menus, or promotions.

## Customer launch readiness

The `/apps/user/` entry is a role-specific wrapper around the shared customer flow in `index.html`; it is not a separate customer implementation.

Live ordering is restricted by the backend to verified, active, non-sample businesses in Mbale City. Do not activate a business until its merchant account, actual menu, add-on prices, delivery fee, and minimum order are confirmed. The admin onboarding catalogue accepts optional add-ons as `add-ons: name=whole UGX price; name=whole UGX price` at the end of a product line.

The customer catalog and admin business directory are loaded from Firebase. New businesses are created through the admin onboarding form and remain unavailable for ordering until linked to a merchant account and activated. Browser-only prototype catalogs and order records are cleared once when the updated app first loads; this does not delete Firestore records. The customer catalog only displays active merchants explicitly marked `sampleData: false`; legacy records with a missing or true `sampleData` flag stay hidden until an administrator saves them as real businesses.

Delivery regions, districts, towns, cities, and landmarks are stored in the Firestore `deliveryLocationDirectory` collection. The existing location list is imported once when the customer app first requests locations; administrators can then manage each level from its own admin navigation section. Location writes are restricted to active administrators through Cloud Functions.

Customer browse categories, their image paths, and business-type mappings are stored in the Firestore `customerCategories` collection. The prior built-in categories are migrated once on the first category request; administrators can add, edit, deactivate, reactivate, or delete categories from the Categories section.

Checkout requests a server quote for live menu items, selected add-ons, delivery fee, and tip before the customer confirms. Order submission revalidates those prices and rejects a changed quote. COD is the primary payment method. MTN Mobile Money and Airtel Money are supported as manual settlement methods: the customer sends the exact total and supplies the transaction reference, and an authenticated administrator must verify and confirm the reference before the order is marked paid. A payment gateway is not required for launch but can replace or complement manual confirmation without changing the order workflow.

Guest order recovery by phone requires Phone sign-in to be enabled in Firebase Authentication and the production domain to be authorized. Enable the Phone provider and add the production domain under Authentication's authorized domains before testing SMS recovery. Orders can be retrieved on another device only after the customer verifies the same phone number used on the order. Existing orders created before phone recovery stored normalized phone numbers are not discoverable by phone; the signed-in browser session can still see its own order history.

The customer-facing [`customer-terms.html`](./customer-terms.html) and [`customer-privacy.html`](./customer-privacy.html) pages are drafts, not approved legal documents. Review them with qualified counsel and confirm retention, processor, cancellation, and refund practices before publishing final terms. The listed customer support contacts are `sadikkirya@gmail.com` and WhatsApp `+971562889428`; confirm they are monitored 24/7 before launch.