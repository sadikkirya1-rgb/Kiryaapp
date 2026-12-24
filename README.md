# Kiryaapp

## Firebase Analytics

The app initializes Firebase and Firebase Analytics from `modules/firebase.js`. Analytics is enabled when supported by the browser and identifies the site with the `site=ingofood` user property. If Firebase cannot initialize, the app continues without Analytics. This integration does not enable Firebase Authentication, Firestore, or Storage.

## Firebase Hosting

The app is hosted at [ingofood.web.app](https://ingofood.web.app). Deploy updates with `firebase deploy --only hosting`.