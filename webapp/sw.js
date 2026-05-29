'use strict';

const CACHE = 'ballgame-v1';

const STATIC = [
  '/app/',
  '/app/style.css',
  '/app/app-core.js',
  '/app/app-map.js',
  '/app/app-planet.js',
  '/app/app-ship.js',
  '/app/app-myplanets.js',
  '/app/app-profile.js',
  '/app/app-leaderboard.js',
  '/app/app-boot.js',
  '/app/planet-viewer.js',
  '/app/vendor/three.module.min.js',
  '/app/vendor/controls/OrbitControls.js',
  '/app/vendor/cloud.png',
  '/app/firebase-sw-config.js',
  '/app/server-config.js',
];

// Firebase compat scripts for background FCM messages.
// Files must be present in webapp/vendor/firebase/ (see README for download instructions).
try {
  importScripts(
    '/app/vendor/firebase/firebase-app-compat.js',
    '/app/vendor/firebase/firebase-messaging-compat.js',
    '/app/firebase-sw-config.js'
  );
  if (typeof firebase !== 'undefined' && typeof FIREBASE_CONFIG !== 'undefined' && FIREBASE_CONFIG.projectId) {
    firebase.initializeApp(FIREBASE_CONFIG);
    const _messaging = firebase.messaging();
    _messaging.onBackgroundMessage(payload => {
      const title = payload.notification && payload.notification.title || 'Ball Game';
      const body  = payload.notification && payload.notification.body  || '';
      self.registration.showNotification(title, {
        body,
        icon: '/app/icons/icon-192.png',
        badge: '/app/icons/icon-192.png',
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
    return existing ? existing.focus() : clients.openWindow('/app/');
  }));
});

self.addEventListener('fetch', e => {
  // Never intercept cross-origin requests (API server, external assets)
  if (!e.request.url.startsWith(self.location.origin)) return;

  // Never intercept API calls or SSE — always go to network
  if (e.request.url.includes('/api/') || e.request.url.includes('/auth/') ||
      e.request.url.includes('/players') || e.request.url.includes('/ships') ||
      e.request.url.includes('/planets') || e.request.url.includes('/items') ||
      e.request.url.includes('/notifications') || e.request.url.includes('/stream')) {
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
