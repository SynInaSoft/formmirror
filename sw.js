// 앱 파일을 기기에 저장해 두고 인터넷 없이도 열리게 한다. 파일을 바꾸면 VERSION을 올린다.
const VERSION = 'fm-v11';
const FILES = [
  './', './index.html', './app.css', './manifest.webmanifest', './icons/icon-152.png', './icons/icon-167.png', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
  './src/app.js', './src/analytics.js', './src/config.js', './src/wake.js', './src/capture.js', './src/display.js',
  './src/core/ring.js', './src/core/pacing.js', './src/core/settings.js', './src/core/review.js', './src/core/lifecycle.js', './src/core/restarter.js', './src/core/stall.js', './src/core/memory.js',
  './src/i18n/index.js', './src/i18n/ko.js', './src/i18n/en.js',
  './vendor/posthog-1.450.0.no-external.js', './vendor/sentry-11.13.0.bundle.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request))
  );
});
