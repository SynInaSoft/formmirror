// 앱 파일을 기기에 저장해 두고 인터넷 없이도 열리게 한다. 파일을 바꾸면 VERSION을 올린다.
const VERSION = 'fm-v21';
const FILES = [
  './', './index.html', './app.css', './manifest.webmanifest', './icons/icon-152.png', './icons/icon-167.png', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png',
  './src/app.js', './src/analytics.js', './src/config.js', './src/wake.js', './src/shell.js', './src/capture.js', './src/display.js', './src/h264.js', './src/pose.js',
  './src/core/ring.js', './src/core/pacing.js', './src/core/paceclock.js', './src/core/settings.js', './src/core/review.js', './src/core/lifecycle.js', './src/core/restarter.js', './src/core/stall.js', './src/core/memory.js', './src/core/layers.js', './src/core/gop.js', './src/core/fpsmode.js', './src/core/fpsguard.js', './src/core/posering.js', './src/core/ratemeter.js',
  './src/core/generation.js',
  './src/i18n/index.js', './src/i18n/ko.js', './src/i18n/en.js',
  './vendor/posthog-1.450.0.no-external.js', './vendor/sentry-11.13.0.bundle.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== MP_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 인터넷이 되면 서버의 최신 파일을 먼저 쓰고(3초 안에 답이 없으면 저장본), 안 되면 저장본.
// 예전엔 저장본을 먼저 써서 새 버전을 올려도 다음번 열 때에야 바뀌었다(12-01 기록 0건 원인).
const NET_WAIT_MS = 3000;
// 자세 인식 파일(약 16MB)은 버전이 고정이라 따로 두고 한 번 받으면 그대로 쓴다(앱 버전이 바뀌어도 다시 받지 않음)
const MP_CACHE = 'fm-mp-0.10.21';
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (new URL(req.url).pathname.includes('/vendor/mediapipe-0.10.21/')) {
    e.respondWith((async () => {
      const c = await caches.open(MP_CACHE);
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok) c.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const net = fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    });
    const timeout = new Promise((r) => setTimeout(r, NET_WAIT_MS, null));
    try {
      const res = await Promise.race([net, timeout]);
      if (res && res.ok) return res;
    } catch (_) { /* 오프라인 */ }
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return net;
  })());
});
