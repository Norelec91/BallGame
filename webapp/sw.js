'use strict';

const CACHE = 'ballgame-v42';

const STATIC = [
  '/',
  '/style.css',
  '/app-state.js',
  '/projection.js',
  '/format.js',
  '/game-time.js',
  '/api.js',
  '/sse.js',
  '/palette.js',
  '/audio.js',
  '/game-enums.js',
  '/ball-utils.js',
  '/inventory-format.js',
  '/stance.js',
  '/onboarding-objectives.js',
  '/galaxy-layout.js',
  '/galaxy-controls.js',
  '/galaxy-scene.js',
  '/app-core.js',
  '/app-map.js',
  '/app-planet.js',
  '/app-ship.js',
  '/app-myplanets.js',
  '/app-profile.js',
  '/app-leaderboard.js',
  '/app-boot.js',
  '/planet-viewer.js',
  '/vue-state.js',
  '/vue-topbar.js',
  '/vendor/vue.esm-browser.js',
  '/vendor/three.module.min.js',
  '/vendor/controls/OrbitControls.js',
  '/vendor/cloud.png',
  '/firebase-sw-config.js',
  '/server-config.js',
  // Soundtrack files under /sounds/music/ are discovered at runtime (see
  // /api/config/music-tracks) and cached on first play, so they are not precached here.
];

// Firebase compat scripts for background FCM messages.
// Files must be present in webapp/vendor/firebase/ (see README for download instructions).
try {
  importScripts(
    '/vendor/firebase/firebase-app-compat.js',
    '/vendor/firebase/firebase-messaging-compat.js',
    '/firebase-sw-config.js'
  );
  if (typeof firebase !== 'undefined' && typeof FIREBASE_CONFIG !== 'undefined' && FIREBASE_CONFIG.projectId) {
    firebase.initializeApp(FIREBASE_CONFIG);
    const _messaging = firebase.messaging();
    _messaging.onBackgroundMessage(payload => {
      const title = payload.notification && payload.notification.title || 'Ball Game';
      const body  = payload.notification && payload.notification.body  || '';
      self.registration.showNotification(title, {
        body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: 'ballgame-notif',
        renotify: true,
      });
    });
  }
} catch (_) {
  // Firebase vendor files not yet available; background FCM messages disabled.
}

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(STATIC)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window' }).then(ws => {
    const existing = ws.find(w => w.url.includes(self.location.origin));
    return existing ? existing.focus() : clients.openWindow('/');
  }));
});

self.addEventListener('fetch', e => {
  // Never intercept cross-origin requests (API server, external assets)
  if (!e.request.url.startsWith(self.location.origin)) return;

  // Never intercept API calls or SSE — always go to network. All API is under /api.
  if (e.request.url.includes('/api/')) {
    return;
  }

  e.respondWith(
    fetch(e.request)
      .then(response => {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(e.request, copy));
        return response;
      })
      .catch(() => caches.match(e.request).then(r => r ?? new Response('', { status: 503, statusText: 'Offline' })))
  );
});
