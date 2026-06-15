'use strict';

const CACHE = 'ballgame-v239';

const STATIC = [
  '/',
  '/style.css',
  // The whole non-3D app is bundled into ballgame-svelte.js now; only the loose three.js stage cluster
  // (webapp/stage/) is precached as separate modules.
  '/stage/galaxy-controls.js',
  '/stage/galaxy-scene.js',
  '/stage/map-declutter.js',
  '/stage/webgl-stage.js',
  '/stage/planet-viewer.js',
  '/svelte-dist/ballgame-svelte.js',
  '/vendor/three.module.min.js',
  '/vendor/controls/OrbitControls.js',
  '/vendor/lines/LineSegmentsGeometry.js',
  '/vendor/lines/LineGeometry.js',
  '/vendor/lines/LineMaterial.js',
  '/vendor/lines/LineSegments2.js',
  '/vendor/lines/Line2.js',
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

  // Never intercept API calls or SSE â€” always go to network. All API is under /api.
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


























