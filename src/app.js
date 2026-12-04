import { FrameRing } from './core/ring.js';
import { createPacer } from './core/pacing.js';
import { DEFAULTS, PRESETS, QUALITY_SIDE, loadSettings, saveSettings, clampDelay, effectiveMirror } from './core/settings.js';
import { createReview } from './core/review.js';
import { createLifecycle } from './core/lifecycle.js';
import { createLayers } from './core/layers.js';
import { t, setLang, detectLang } from './i18n/index.js';
import { openCamera, closeCamera, startCapture } from './capture.js';
import { createDisplay } from './display.js';
import { probeH264, startH264Capture, createH264Display } from './h264.js';
import { chooseFpsMode } from './core/fpsmode.js';
import { arrayStore } from './core/gop.js';
import { createLowFpsGuard } from './core/fpsguard.js';
import { PoseRing, poseAt } from './core/posering.js';
import { loadPose, drawSkeleton } from './pose.js';
import { keepAwake } from './wake.js';
import { createRestarter } from './core/restarter.js';
import { createPaceClock } from './core/paceclock.js';
const paceClock = createPaceClock();
import { isStalled } from './core/stall.js';
import { usedBytes, createMemoryGuard } from './core/memory.js';
import { createAnalytics, loadScriptTag } from './analytics.js';
import analyticsConfig from './config.js';

const $ = (id) => document.getElementById(id);
// 로컬 시험(127.0.0.1·localhost)은 지표·오류 보고를 보내지 않는다(실제 사용 기록이 섞이지 않게)
const isLocal = ['127.0.0.1', 'localhost'].includes(location.hostname);
const analytics = createAnalytics({ config: isLocal ? {} : analyticsConfig, loadScript: loadScriptTag, win: window });
analytics.start();
const MEM_CAP = 300e6; // iPad 고화질 65초 ≈ 200MB(12-01 실측 한 장 약 100KB), 재원님 12-01 승인
const REVIEW_MS = 60000;
const LOCK_HOLD_MS = 2000;
const SHEET_IDLE_MS = 8000;

const storage = (() => { try { return window.localStorage; } catch (_) { return null; } })();
let settings = loadSettings(storage);
let ring = new FrameRing({ keepMs: 65000 });
const memGuard = createMemoryGuard({ cap: MEM_CAP, cooldownMs: 65000 });
const pacer30 = createPacer({ minIntervalMs: 33 });
const pacer60 = createPacer({ minIntervalMs: 1000 / 60, tolMs: 8 });
let pacer = pacer30;
const dispJpeg = createDisplay($('view'));
const dispH264 = createH264Display($('view'), { onFatal: (e) => fallbackTo30('decoder', e) });
let disp = dispJpeg;

// ---------- 60fps(웹 60) ----------
// 기본으로 60을 시도한다(재원님 12-04 「둘다 가로 하자」, iPad 실측 59.3fps). 기기가 못 하면 30.
// 주소 ?fps=30 으로 열면 이 기기에선 끄고(기억), ?fps=60 으로 다시 켠다.
const FPS_KEY = 'fm.fps60';
const want60 = (() => {
  const q = new URLSearchParams(location.search).get('fps');
  try {
    if (q === '60') storage && storage.setItem(FPS_KEY, '1');
    if (q === '30') storage && storage.setItem(FPS_KEY, '0');
    return !(storage && storage.getItem(FPS_KEY) === '0');
  } catch (_) { return q !== '30'; }
})();
const fpsGuard = createLowFpsGuard({ minFps: 50, holdMs: 10000, warmupMs: 5000 });
let force30 = false;       // 60 방식이 실패하면 이번 실행 동안 30으로
let fpsMode = 30, fpsWhy = 'off';
function fallbackTo30(where, e, fps) {
  if (fpsMode !== 60 || force30) return;
  force30 = true;
  analytics.track('fps60_fallback', { where, kind: (e && e.name) || 'unknown', fps: typeof fps === 'number' ? Math.round(fps * 10) / 10 : null });
  if (review) closeTop();
  startEngine().catch((err) => showCamError(err));
}
async function decideFps() {
  if (!want60 || force30) return chooseFpsMode({ want: false });
  let capsMax, actual;
  try { const c = cam.track.getCapabilities ? cam.track.getCapabilities() : {}; capsMax = c.frameRate && c.frameRate.max; } catch (_) {}
  try { actual = cam.track.getSettings().frameRate; } catch (_) {}
  const probe = capsMax >= 60 && actual >= 50 ? await probeH264(cam.video.videoWidth, cam.video.videoHeight) : null;
  const r = chooseFpsMode({ want: true, capsMax, actual, enc: !!probe, dec: !!probe });
  return { ...r, probe };
}

let cam = null, cap = null, running = false, started = false, startedAt = 0, reviewFrames = null, stallCount = 0;
let review = null, locked = false;
let lagMs = null, wakeMode = 'none', sideCap = QUALITY_SIDE[settings.quality];
let lastTick = performance.now();
let lastPerfAt = performance.now();
let lastDraws = 0, lastCaptured = 0;
// 30초 창 안의 끊김·메모리 변화 기록(속도 기록용)
let win = { gapMax: 0, slow: 0, fpsMin: Infinity, mbMin: Infinity, mbMax: 0, sampleAt: 0 };
let lastJankAt = 0;
const mbHist = []; // 최근 3초 [시각, 링 MB]

// ---------- 언어 ----------
const qsLang = new URLSearchParams(location.search).get('lang');
setLang(qsLang === 'ko' || qsLang === 'en' ? qsLang : detectLang(navigator));
document.documentElement.lang = qsLang === 'en' || (!qsLang && detectLang(navigator) === 'en') ? 'en' : 'ko';
function applyI18n() {
  document.title = t('appName');
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); el.title = t(el.dataset.i18nAria); });
}
applyI18n();

// ---------- 토스트 ----------
let toastTimer = null;
function toast(msg, ms = 4000) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- 설정 저장 ----------
function update(patch) {
  settings = { ...settings, ...patch };
  saveSettings(storage, settings);
  renderSettings();
}

// ---------- 카메라 ----------
async function openEngine() {
  stopEngine();
  ring.clear(); poseRing.clear(); dispJpeg.reset(); dispH264.reset(); memGuard.reset(); paceClock.reset();
  const try60 = want60 && !force30;
  cam = await openCamera({ facing: settings.facing, fps: try60 ? 60 : 30 });
  cam.track.addEventListener('ended', () => { if (started && document.visibilityState === 'visible') restartAfterStall(); });
  const fm = await decideFps();
  fpsMode = fm.mode; fpsWhy = fm.why;
  if (fpsMode === 60) {
    ring = new FrameRing({ keepMs: 65000, keyAligned: true });
    pacer = pacer60; pacer.reset();
    disp = dispH264; disp.setSource(ring);
    cap = startH264Capture({ video: cam.video, ring, pacer, paceClock, config: fm.probe, onFatal: (e) => fallbackTo30('encoder', e) });
  } else {
    if (try60) { try { await cam.track.applyConstraints({ frameRate: { ideal: 30 } }); } catch (_) { /* 60으로 와도 박자가 30으로 솎음 */ } }
    if (ring.keyAligned) ring = new FrameRing({ keepMs: 65000 });
    pacer = pacer30; pacer.reset();
    disp = dispJpeg;
    cap = startCapture({ video: cam.video, ring, pacer, maxSide: Math.min(sideCap, QUALITY_SIDE[settings.quality]), quality: 0.7, paceClock });
  }
  if (try60) analytics.track('fps_mode', { mode: fpsMode, why: fpsWhy, codec: fm.probe ? fm.probe.codec : '' });
  running = true;
  startedAt = performance.now();
  fpsGuard.start(startedAt);
  wakeMode = await keepAwake();
  if (wakeMode === 'none') toast(t('wakeFail'), 6000);
}
const restarter = createRestarter(openEngine);
const startEngine = () => restarter.request();

function restartAfterStall() {
  if (restarter.busy) return;
  stallCount++;
  toast(t('camStalled'));
  startEngine().catch((e) => showCamError(e));
}

function showCamError(e) {
  analytics.track('camera_error', { kind: (e && e.name) || 'unknown', at: 'restart' });
  stopEngine();
  disp.reset();
  $('ready').hidden = true;
  $('camErrTxt').textContent = cameraErrorText(e);
  $('camErr').hidden = false;
}
$('camRetry').onclick = () => {
  $('camErr').hidden = true;
  startEngine().catch((e) => showCamError(e));
};

function stopEngine() {
  running = false;
  if (cap) { cap.stop(); cap = null; }
  if (cam) { closeCamera(cam); cam = null; }
}

function cameraErrorText(e) {
  return e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? t('errDenied') : t('errCamera');
}

async function onStart() {
  $('startErr').hidden = true;
  $('startBtn').disabled = true;
  try {
    await startEngine();
    started = true;
    $('startScreen').hidden = true;
    $('main').hidden = false;
    ensurePose();
    analytics.track('camera_started', { pose: settings.pose, fps_mode: fpsMode, delay_sec: settings.delaySec, quality: settings.quality, facing: settings.facing });
  } catch (e) {
    analytics.track('camera_error', { kind: (e && e.name) || 'unknown', at: 'start' });
    $('startErr').textContent = cameraErrorText(e);
    $('startErr').hidden = false;
  }
  $('startBtn').disabled = false;
}

// ---------- 그리기 루프 ----------
function loop() {
  const now = performance.now();
  const dt = Math.min(200, now - lastTick);
  lastTick = now;
  const mirror = effectiveMirror(settings);
  if (review) {
    review.tick(dt);
    disp.show(review.current(), { mirror, ahead: review.playing ? 3 : 0 });
    drawPoseOverlay(mirror);
    renderReview();
  } else if (running) {
    const delayMs = settings.delaySec * 1000;
    const frame = ring.frameAt(now - delayMs);
    disp.show(frame, { mirror, ahead: 3 });
    drawPoseOverlay(mirror);
    lagMs = frame ? now - frame.t : null;
    const fill = ring.fillRatio(now, delayMs);
    const ready = !frame;
    $('ready').hidden = !ready;
    if (ready) {
      $('readyFill').style.width = `${Math.round(fill * 100)}%`;
      $('readyTxt').textContent = t('ready', { a: Math.min(settings.delaySec, Math.floor((fill * delayMs) / 1000)), b: settings.delaySec });
    }
    checkMemory();
    if (isStalled({ running, newestT: ring.newestT, startedAt, now }) && !restarter.busy) restartAfterStall();
  }
  if (review && running) checkMemory();
  runPose(now);
  if (running) {
    // 끊김 감지: 화면 갱신 간격이 길면(메인 스레드가 막힘) 그 순간 메모리 변화와 함께 기록
    const gap = now - (loop.prevAt || now);
    const mbNow = ring.bytes / 1e6;
    mbHist.push([now, mbNow]);
    while (mbHist.length && mbHist[0][0] < now - 3000) mbHist.shift();
    if (gap > win.gapMax) win.gapMax = gap;
    if (gap > 100) win.slow++;
    if (mbNow < win.mbMin) win.mbMin = mbNow;
    if (mbNow > win.mbMax) win.mbMax = mbNow;
    if (now - win.sampleAt > 500) {
      win.sampleAt = now;
      const f = pacer.stats(now).fps;
      if (now - startedAt > 5000 && f > 0 && f < win.fpsMin) win.fpsMin = f;
      // 60 방식인데 저장이 10초 넘게 50fps 아래면(덜 주는 카메라·열로 느려짐) 이번 실행은 30으로
      if (fpsMode === 60 && !force30 && fpsGuard.check(now, f)) fallbackTo30('low_fps', null, f);
    }
    if (gap > 250 && now - lastJankAt > 10000 && now - startedAt > 5000) {
      lastJankAt = now;
      const mb3 = mbHist.length ? mbHist[0][1] : mbNow;
      analytics.track('jank', { gap_ms: Math.round(gap), mb: Math.round(mbNow), mb_change_3s: Math.round((mbNow - mb3) * 10) / 10, stalls: stallCount, review: !!review });
    }
  }
  loop.prevAt = now;
  if (running && now - lastPerfAt > 30000) {
    // 실기기 속도 기록(영상 아님, 숫자만): fps가 떨어질 때 인코딩 탓인지 카메라 탓인지 가르기 위함
    lastPerfAt = now;
    const st = pacer.stats(now);
    const drawsNow = disp.drawCount;
    const pr = ring.takeStats();
    const pc = paceClock.take();
    const capNow = st.captured;
    analytics.track('perf', { fps_mode: fpsMode, fell30: force30, pose: settings.pose, pose_ms: pose ? Math.round(pose.msAvg * 10) / 10 : null, pose_n: poseN, pose_found: poseN ? Math.round((poseFound * 100) / poseN) : null, clock: pc.mode, cb_n: pc.calls, cb_kept: capNow - lastCaptured, cb_gap_max: Math.round(pc.gapMax), cb_fps_min: Math.round(pc.fpsMin * 10) / 10, fps: Math.round(st.fps * 10) / 10, enc_ms: Math.round(st.encodeMs), enc_recent_ms: Math.round(st.encRecentMs), enc_max_ms: Math.round(st.encMaxMs), draw_ms: Math.round(disp.drawMs), draws: drawsNow - lastDraws, skip: st.skippedBusy, fps_min: win.fpsMin === Infinity ? 0 : Math.round(win.fpsMin * 10) / 10, gap_max: Math.round(win.gapMax), slow: win.slow, mb_min: win.mbMin === Infinity ? 0 : Math.round(win.mbMin), mb_max: Math.round(win.mbMax), prune_max: pr.maxDrop, prune_ms: Math.round(pr.maxMs * 10) / 10, pruned: pr.dropped, stalls: stallCount, mb: Math.round(ring.bytes / 1e6), frames: ring.length, side: cap ? Math.max(cap.size.w, cap.size.h) : 0, quality: settings.quality, review: !!review });
    lastDraws = drawsNow; lastCaptured = capNow; poseN = 0; poseFound = 0;
    win = { gapMax: 0, slow: 0, fpsMin: Infinity, mbMin: Infinity, mbMax: 0, sampleAt: 0 };
  }
  if (settings.diag && running) {
    const st = pacer.stats(now);
    $('diag').textContent = `${st.fps.toFixed(1)} fps · skip ${st.skippedBusy} · enc ${st.encRecentMs.toFixed(1)}(max ${st.encMaxMs.toFixed(0)})ms\n` +
      `lag ${lagMs === null ? '–' : Math.round(lagMs)}ms · ${(ring.bytes / 1e6).toFixed(1)}MB · ${ring.length}f\n` +
      `${fpsMode}fps(${fpsWhy}${force30 ? ',fell30' : ''})${pose && settings.pose ? ` pose ${pose.msAvg.toFixed(0)}ms` : ''} ${cap ? cap.mode : ''} ${cap ? cap.size.w + 'x' + cap.size.h : ''} · wake ${wakeMode} · stall ${stallCount}`;
  }
  requestAnimationFrame(loop);
}

// ---------- 뼈대 겹쳐 보기(자세 인식) ----------
// 지금 카메라 화면에서 초당 약 10번 자세를 찾아 시각과 함께 쌓고, 몇 초 늦게 보이는 프레임 시각의 자세를 겹쳐 그린다.
const POSE_EVERY_MS = 100;
const poseRing = new PoseRing({ keepMs: 65000 });
let pose = null, poseLoading = false, poseFailed = false, reviewPoses = null;
let lastPoseAt = 0, poseN = 0, poseFound = 0, poseDrawnT = undefined, poseDrawnMirror = null;
async function ensurePose() {
  if (pose || poseLoading || poseFailed || !settings.pose) return;
  poseLoading = true;
  toast(t('poseLoading'), 10000);
  try {
    pose = await loadPose();
    $('toast').hidden = true;
    analytics.track('pose_ready', { delegate: pose.delegate, load_ms: Math.round(pose.loadMs), fps_mode: fpsMode });
  } catch (e) {
    poseFailed = true;
    toast(t('poseFail'), 5000);
    analytics.track('pose_error', { kind: (e && e.name) || 'unknown' });
  }
  poseLoading = false;
  renderSettings();
}
function runPose(now) {
  if (!pose || !settings.pose || !running || !cam) return;
  const every = pose.msAvg > 35 ? POSE_EVERY_MS * 2 : POSE_EVERY_MS; // 느린 기기는 초당 5번
  if (now - lastPoseAt < every) return;
  lastPoseAt = now;
  let lm = null;
  try { lm = pose.detect(cam.video); } catch (_) { return; }
  poseRing.push(now, lm);
  poseN++; if (lm) poseFound++;
}
function drawPoseOverlay(mirror) {
  const pv = $('poseView');
  const on = settings.pose && !!pose;
  if (pv.hidden !== !on) pv.hidden = !on;
  if (!on) { poseDrawnT = undefined; return; }
  const T = disp.shownT;
  if (T === poseDrawnT && mirror === poseDrawnMirror) return;
  poseDrawnT = T; poseDrawnMirror = mirror;
  const v = $('view');
  const lm = T === null ? null : (review && reviewPoses ? poseAt(reviewPoses, T) : poseRing.at(T));
  drawSkeleton(pv, lm, v.width, v.height, mirror);
}

function checkMemory() {
  if (!cap || !memGuard.shouldLower(usedBytes(ring, review ? reviewFrames : null), performance.now())) return;
  const side = Math.max(cap.size.w, cap.size.h);
  if (side > QUALITY_SIDE.normal) {
    sideCap = QUALITY_SIDE.normal; // 이번 실행에서만 낮춤(저장된 설정은 그대로)
    cap.setMaxSide(sideCap);
  } else {
    sideCap = Math.max(360, Math.round(cap.size.w > cap.size.h ? cap.size.w * 0.75 : cap.size.h * 0.75));
    cap.setMaxSide(sideCap);
  }
  ring.trimBefore(performance.now() + 10000 - ring.keepMs); // 오래된 10초를 비움. 한꺼번에 말고 프레임마다 4장씩(끊김 방지)
  toast(t('memLow'));
  analytics.track('memory_lowered', { side: sideCap });
}

// ---------- 층(시트·되돌려보기): 뒤로 가기 = 한 단계 닫기 ----------
const layers = createLayers(history);
const openLayer = (name, closeFn) => layers.open(name, closeFn);
const closeTop = () => layers.close();
window.addEventListener('popstate', () => {
  if (layers.isPendingBack()) { layers.onPop(); return; }
  if (locked) { layers.pushState({ fm: 'lock' }); return; }
  layers.onPop();
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !locked) closeTop(); });

// ---------- 시트(딜레이·설정): 8초 무조작이면 닫힘 ----------
let sheetIdle = null;
function bumpIdle() {
  clearTimeout(sheetIdle);
  const top = layers.top();
  if (!top || (top.name !== 'delay' && top.name !== 'settings')) return;
  const name = top.name;
  sheetIdle = setTimeout(() => { const t2 = layers.top(); if (t2 && t2.name === name) closeTop(); }, SHEET_IDLE_MS);
}
function showSheet(id, name) {
  if (layers.has(name)) return;
  $('sheetBack').hidden = false; $(id).hidden = false;
  openLayer(name, () => { $(id).hidden = true; $('sheetBack').hidden = true; clearTimeout(sheetIdle); });
  bumpIdle();
}
// 시트 안을 만지는 동안은 닫지 않음
['delaySheet', 'setSheet'].forEach((id) => $(id).addEventListener('pointerdown', bumpIdle));
function setDelay(n) { update({ delaySec: clampDelay(n) }); bumpIdle(); }

const presetBox = $('presets');
for (const p of PRESETS) {
  const b = document.createElement('button');
  b.className = 'btn'; b.dataset.preset = String(p); b.textContent = t('delayUnit', { n: p });
  b.onclick = () => setDelay(p);
  presetBox.appendChild(b);
}
$('dMinus').onclick = () => setDelay(settings.delaySec - 1);
$('dPlus').onclick = () => setDelay(settings.delaySec + 1);
$('delayBtn').onclick = () => showSheet('delaySheet', 'delay');
$('setBtn').onclick = () => showSheet('setSheet', 'settings');
$('sheetBack').onclick = () => closeTop();
document.querySelectorAll('.closeSheet').forEach((b) => { b.onclick = () => closeTop(); });

// ---------- 설정 시트 ----------
$('sFacing').onclick = async () => {
  update({ facing: settings.facing === 'user' ? 'environment' : 'user' });
  try { await startEngine(); } catch (e) { showCamError(e); }
};
$('sMirror').onclick = () => update({ mirror: !effectiveMirror(settings) });
$('sQuality').onclick = () => {
  update({ quality: settings.quality === 'high' ? 'normal' : 'high' });
  sideCap = QUALITY_SIDE.high;
  if (cap) cap.setMaxSide(QUALITY_SIDE[settings.quality]);
};
$('sDiag').onclick = () => update({ diag: !settings.diag });
$('sPose').onclick = () => { update({ pose: !settings.pose }); if (settings.pose) { poseFailed = false; ensurePose(); } analytics.track('pose_toggle', { on: settings.pose }); };
$('sFull').onclick = async () => {
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  } else if (req) {
    try { await req.call(el); } catch (_) { toast(t('addToHome')); }
  } else {
    toast(t('addToHome'), 6000);
  }
};

function renderSettings() {
  $('delayNum').textContent = String(settings.delaySec);
  $('dVal').textContent = t('delayUnit', { n: settings.delaySec });
  presetBox.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.preset) === settings.delaySec));
  $('sFacing').textContent = settings.facing === 'user' ? t('cameraFront') : t('cameraBack');
  const m = effectiveMirror(settings);
  $('sMirror').textContent = m ? t('on') : t('off');
  $('sMirror').classList.toggle('on', m);
  $('sQuality').textContent = settings.quality === 'high' ? t('qualityHigh') : t('qualityNormal');
  $('sDiag').textContent = settings.diag ? t('on') : t('off');
  $('sDiag').classList.toggle('on', settings.diag);
  $('sPose').textContent = settings.pose ? t('on') : t('off');
  $('sPose').classList.toggle('on', settings.pose);
  $('diag').hidden = !settings.diag;
}
renderSettings();

// ---------- 되돌려보기 ----------
function enterReview() {
  const now = performance.now();
  const frames = ring.snapshot(now - REVIEW_MS, now);
  if (!frames.length) { toast(t('rewindEmpty'), 3000); return; }
  review = createReview(frames, { pressT: now, delayMs: settings.delaySec * 1000 });
  reviewFrames = frames;
  reviewPoses = poseRing.snapshot(frames[0].t, frames[frames.length - 1].t);
  if (disp === dispH264) disp.setSource(arrayStore(frames));
  review.setRate(settings.rate);
  analytics.track('review_opened', { delay_sec: settings.delaySec, frames: frames.length });
  disp.reset();
  $('main').hidden = true; $('review').hidden = false;
  openLayer('review', () => { review = null; reviewFrames = null; reviewPoses = null; disp.reset(); if (disp === dispH264) disp.setSource(ring); $('review').hidden = true; $('main').hidden = false; });
  renderReview(true);
}
let lastRev = '';
function renderReview(force) {
  if (!review) return;
  const key = `${review.index}|${review.playing}|${review.rate}`;
  if (!force && key === lastRev) return;
  lastRev = key;
  $('revOffset').textContent = t('rewindOffset', { n: Math.abs(review.offsetSec()).toFixed(1) });
  $('revPlay').textContent = review.playing ? '⏸' : '▶';
  $('revPlay').setAttribute('aria-label', review.playing ? t('pause') : t('play'));
  if (!seeking) $('revSeek').value = String(Math.round(review.ratio() * 1000));
  $('revRates').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.rate) === review.rate));
}
let seeking = false;
$('rewindBtn').onclick = enterReview;
$('revClose').onclick = () => closeTop();
$('revBack').onclick = () => { review && review.step(-1); };
$('revFwd').onclick = () => { review && review.step(1); };
$('revPlay').onclick = () => { review && review.toggle(); };
$('revRates').querySelectorAll('button').forEach((b) => {
  b.onclick = () => { if (!review) return; const r = Number(b.dataset.rate); review.setRate(r); update({ rate: r }); };
});
const seek = $('revSeek');
seek.addEventListener('input', () => { seeking = true; if (review) { if (review.playing) review.toggle(); review.seekRatio(Number(seek.value) / 1000); } });
seek.addEventListener('change', () => { seeking = false; });

// ---------- 잠금 ----------
let holdTimer = null, holdStart = 0, holdRaf = 0;
const ringEl = $('lockRing'), ringCircle = ringEl.querySelector('circle');
function setLocked(v) {
  if (v === locked) return;
  if (v) layers.pushState({ fm: 'lock' });
  else layers.back();
  locked = v;
  $('lockLayer').hidden = !v;
  $('main').classList.toggle('locked', v);
  document.querySelectorAll('#main .btn, #main .delay').forEach((b) => { b.style.visibility = v ? 'hidden' : ''; });
}
function holdCancel() {
  clearTimeout(holdTimer); cancelAnimationFrame(holdRaf);
  ringEl.hidden = true; ringCircle.style.strokeDashoffset = '100';
}
function holdAnim() {
  const p = Math.min(1, (performance.now() - holdStart) / LOCK_HOLD_MS);
  ringCircle.style.strokeDashoffset = String(100 - p * 100);
  if (p < 1) holdRaf = requestAnimationFrame(holdAnim);
}
const lockLayer = $('lockLayer');
lockLayer.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  holdCancel();
  holdStart = performance.now();
  ringEl.hidden = false;
  holdRaf = requestAnimationFrame(holdAnim);
  holdTimer = setTimeout(() => { holdCancel(); setLocked(false); }, LOCK_HOLD_MS);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => lockLayer.addEventListener(ev, holdCancel));
lockLayer.addEventListener('contextmenu', (e) => e.preventDefault());
$('lockBtn').onclick = () => setLocked(true);

// ---------- 앱 전환 ----------
const lifecycle = createLifecycle({
  ring: { clear: () => ring.clear() },
  onRestart: () => {
    if (review) closeTop();
    startEngine().catch((e) => showCamError(e));
  },
});
document.addEventListener('visibilitychange', () => {
  if (!started) return; // 시작 전에는 무시
  const hidden = document.visibilityState === 'hidden';
  if (hidden) stopEngine();
  lifecycle.handleVisibility(hidden);
});

// ---------- 시작 ----------
const supported = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof createImageBitmap === 'function';
if (!supported) {
  $('startBtn').hidden = true;
  $('startErr').textContent = t('errUnsupported');
  $('startErr').hidden = false;
} else {
  $('startBtn').onclick = onStart;
}
requestAnimationFrame(loop);

window.__fm = {
  get lagMs() { return lagMs; },
  get settings() { return settings; },
  get review() { return review; },
  get locked() { return locked; },
  get ring() { return ring; },
  get fpsMode() { return fpsMode; },
  get fpsWhy() { return fpsWhy; },
  get disp() { return disp; },
  get force30() { return force30; },
  get pose() { return pose; },
  poseRing,
  get poseStats() { return { n: poseN, found: poseFound }; },
  DEFAULTS,
};

// ---------- 새 버전 반영 ----------
// 홈 화면 앱은 저장해 둔 옛 파일로 먼저 열린다. 새 서비스 워커가 자리를 잡으면
// 카메라를 켜기 전이면 바로, 켠 뒤면 화면을 벗어날 때 다시 불러와 새 코드로 바꾼다.
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let pendingReload = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // 첫 설치는 이미 최신 파일
    if (!started) location.reload();
    else pendingReload = true;
  });
  document.addEventListener('visibilitychange', () => {
    if (pendingReload && document.visibilityState === 'hidden') location.reload();
  });
}
