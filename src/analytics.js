// PostHog(사용 지표)·Sentry(오류 보고). 키가 비어 있으면 아무것도 불러오지 않는다.
// 카메라 영상·사진은 절대 보내지 않는다: 이벤트 값은 숫자·짧은 글자·참거짓만 통과한다.
export const POSTHOG_FILE = 'vendor/posthog-1.450.0.no-external.js';
export const SENTRY_FILE = 'vendor/sentry-11.13.0.bundle.min.js';

export function cleanProps(props) {
  const out = {};
  for (const [k, v] of Object.entries(props || {})) {
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 64)) out[k] = v;
  }
  return out;
}

// shell: 앱 껍데기 구분('ios-app' | 'android-app' | ''=웹). 있으면 모든 이벤트·오류에 붙인다.
export function createAnalytics({ config, loadScript, win, shell = '' }) {
  const cfg = config || {};
  let ph = null, sentry = null, done = false;
  const queue = [];

  async function start() {
    if (cfg.posthogKey) {
      try {
        await loadScript(POSTHOG_FILE);
        ph = win.posthog || null;
        if (ph) {
          ph.init(cfg.posthogKey, {
            api_host: cfg.posthogHost || 'https://us.i.posthog.com',
            autocapture: false,
            capture_pageview: true,
            disable_session_recording: true,
            disable_surveys: true,
            persistence: 'localStorage',
          });
          ph.register({ app: 'formmirror', platform: 'web', ...(cfg.release ? { ver: String(cfg.release).replace(/^formmirror@/, '') } : {}), ...(shell ? { shell } : {}) });
        }
      } catch (_) { ph = null; }
    }
    if (cfg.sentryDsn) {
      try {
        await loadScript(SENTRY_FILE);
        sentry = win.Sentry || null;
        if (sentry) sentry.init({ dsn: cfg.sentryDsn, release: cfg.release, sendDefaultPii: false, tracesSampleRate: 0, ...(shell ? { initialScope: { tags: { shell } } } : {}) });
      } catch (_) { sentry = null; }
    }
    done = true;
    for (const [e, p] of queue.splice(0)) track(e, p);
  }

  function track(event, props) {
    if (!done) { if (queue.length < 50) queue.push([event, props]); return; }
    if (!ph) return;
    try { ph.capture(event, cleanProps(props)); } catch (_) {}
  }

  function error(e) {
    if (!sentry) return;
    try { sentry.captureException(e); } catch (_) {}
  }

  return { start, track, error, get enabled() { return !!(ph || sentry); } };
}

export function loadScriptTag(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => resolve(); s.onerror = () => reject(new Error('load ' + src));
    document.head.appendChild(s);
  });
}
