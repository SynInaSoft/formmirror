// 설정 기본값·저장·검사. 저장소는 localStorage 같은 { getItem, setItem }.
export const DEFAULTS = Object.freeze({ delaySec: 5, facing: 'environment', mirror: null, quality: 'normal', rate: 1, diag: false, pose: false });
export const PRESETS = [3, 5, 8, 10, 15, 20, 30];
export const QUALITY_SIDE = { normal: 640, high: 960 };
export const RATES = [0.25, 0.5, 1];
const KEY = 'fm.settings';

export function clampDelay(n) {
  const v = Number(n);
  if (typeof n === 'boolean' || n === null || n === '' || !Number.isFinite(v)) return DEFAULTS.delaySec;
  return Math.max(3, Math.min(30, Math.round(v)));
}

function sanitize(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    delaySec: 'delaySec' in r ? clampDelay(r.delaySec) : DEFAULTS.delaySec,
    facing: r.facing === 'user' || r.facing === 'environment' ? r.facing : DEFAULTS.facing,
    mirror: typeof r.mirror === 'boolean' ? r.mirror : null,
    quality: Object.prototype.hasOwnProperty.call(QUALITY_SIDE, r.quality) ? r.quality : DEFAULTS.quality,
    rate: RATES.includes(r.rate) ? r.rate : DEFAULTS.rate,
    diag: r.diag === true,
    pose: r.pose === true,
  };
}

export function loadSettings(storage) {
  try {
    const txt = storage && storage.getItem(KEY);
    return sanitize(txt ? JSON.parse(txt) : null);
  } catch (_) {
    return { ...DEFAULTS };
  }
}

export function saveSettings(storage, s) {
  try { storage && storage.setItem(KEY, JSON.stringify(sanitize(s))); } catch (_) { /* 저장 못 해도 앱은 계속 */ }
}

export function effectiveMirror(s) {
  return typeof s.mirror === 'boolean' ? s.mirror : s.facing === 'user';
}
