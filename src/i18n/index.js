import ko from './ko.js';
import en from './en.js';

const DICTS = { ko, en };
let cur = 'ko';

export function detectLang(nav) {
  const list = (nav && (nav.languages && nav.languages.length ? nav.languages : [nav.language])) || [];
  for (const l of list) {
    const base = String(l || '').toLowerCase().split('-')[0];
    if (base in DICTS) return base;
  }
  return 'en';
}

export function setLang(lang) { if (lang in DICTS) cur = lang; }
export function getLang() { return cur; }

export function t(key, params) {
  let s = DICTS[cur][key] ?? DICTS.en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
