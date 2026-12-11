import { FrameRing } from './core/ring.js';
import { createPacer } from './core/pacing.js';
import { DEFAULTS, PRESETS, QUALITY_SIDE, loadSettings, saveSettings, clampDelay, effectiveMirror } from './core/settings.js';
import { createReview } from './core/review.js';
import { createLifecycle } from './core/lifecycle.js';
import { createLayers } from './core/layers.js';
import { t, setLang, detectLang } from './i18n/index.js';
import { openCamera, closeCamera, startCapture, raiseCameraFps, restoreCameraFps, countCameraFrames } from './capture.js';
import { createDisplay } from './display.js';
import { probeH264, startH264Capture, createH264Display } from './h264.js';
import { chooseFpsMode, readFpsCap, fpsParams, pre120, judge120Camera, restoredOk, stepDown, CODECS_120, measured120, fell120Saved, fell120Value } from './core/fpsmode.js';
import { createGeneration } from './core/generation.js';
import { arrayStore } from './core/gop.js';
import { createLowFpsGuard, createHoldGuard } from './core/fpsguard.js';
import { createRateMeter } from './core/ratemeter.js';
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
import { detectShell } from './shell.js';

const $ = (id) => document.getElementById(id);
// 스토어 앱 안이면 'ios-app'·'android-app'(앱은 기기 안 127.0.0.1 서버로 연다), 브라우저면 ''
const shell = detectShell(location);
// 로컬 시험(127.0.0.1·localhost)은 지표·오류 보고를 보내지 않는다(실제 사용 기록이 섞이지 않게). 스토어 앱은 보낸다
const isLocal = !shell && ['127.0.0.1', 'localhost'].includes(location.hostname);
const analytics = createAnalytics({ config: isLocal ? {} : analyticsConfig, loadScript: loadScriptTag, win: window, shell });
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
const P60 = fpsParams(60), P120 = fpsParams(120);
const pacer60 = createPacer({ minIntervalMs: P60.intervalMs, tolMs: P60.tolMs });
const pacer120 = createPacer({ minIntervalMs: P120.intervalMs, tolMs: P120.tolMs });
let pacer = pacer30;
const dispJpeg = createDisplay($('view'));
const dispH264 = createH264Display($('view'), { onFatal: (e) => fallbackFps('decoder', e) });
let disp = dispJpeg;

// ---------- 고프레임(웹 60·120) ----------
// 기본은 자동: 120 → 60 → 30 중 기기가 되는 만큼(60은 재원님 12-04 「둘다 가로 하자」, iPad 실측 59.3fps).
// 주소 ?fps=30 / ?fps=60 / ?fps=120 으로 이 기기 상한을 정하고 기억한다(옛 저장값 '0'=30 상한, '1'=기본).
const FPS_KEY = 'fm.fps60';
// 120 → 60으로 낮춘 기억(값 = 그때 release, 사전 측정 탈락이면 '|measured'). 같은 버전에선 다음 실행도 60부터, 새 버전이나 ?fps=120 이면 다시 시도
const FELL120_KEY = 'fm.fell120';
const RELEASE = analyticsConfig.release;
const userCap = (() => {
  const q = new URLSearchParams(location.search).get('fps');
  let stored = null;
  try { stored = storage && storage.getItem(FPS_KEY); } catch (_) {}
  const r = readFpsCap(q, stored);
  if (r.save !== null) { try { storage && storage.setItem(FPS_KEY, r.save); } catch (_) {} }
  if (q === '120') { try { storage && storage.removeItem(FELL120_KEY); } catch (_) {} }
  return r.cap;
})();
let saved120 = (() => { try { return fell120Saved(storage && storage.getItem(FELL120_KEY), RELEASE); } catch (_) { return ''; } })();
function remember120(why) {
  saved120 = why === 'cam_measured' ? 'measured_saved' : 'fell_saved';
  try { storage && storage.setItem(FELL120_KEY, fell120Value(RELEASE, why)); } catch (_) {}
}
let no120Run = false;      // 카메라를 60으로 되돌리지 못해 다시 연 실행: 이번 실행은 120을 다시 시도하지 않음
let runCap = userCap;      // 이번 실행 상한. 저속·오류면 한 단계씩 낮춘다(120 → 60 → 30)
let fpsGuard = createLowFpsGuard({ minFps: P60.guardMin, holdMs: 10000, warmupMs: 5000 });
const decodeGuard = createHoldGuard({ holdMs: 10000, warmupMs: 5000 }); // 120: 해독이 못 따라가 화면이 뒤처짐
const rafMeter = createRateMeter();   // 화면 갱신 주사율(rVFC가 이 박자에 묶임)
let force30 = false;       // 60 방식이 실패하면 이번 실행 동안 30으로
let fell60 = false;        // 120 방식이 실패해 이번 실행 동안 60으로
let fpsMode = 30, fpsWhy = 'off', why120 = '', fpsSrc = '';
let curP = fpsParams(30);
function fallbackFps(where, e, fps) {
  const from = fpsMode;
  if (from < 60 || runCap < from) return; // 30이거나 이미 낮추는 중
  runCap = stepDown(from);
  const props = { where, kind: (e && e.name) || 'unknown', fps: typeof fps === 'number' ? Math.round(fps * 10) / 10 : null };
  if (from === 120) {
    fell60 = true; dispH264.resetErrors(); analytics.track('fps120_fallback', props);
    remember120(where);
  }
  else { force30 = true; analytics.track('fps60_fallback', props); }
  if (review) closeTop();
  startEngine().catch((err) => showCamError(err));
}
// c: 이번 시작이 연 카메라(전역은 그사이 숨김으로 null이 될 수 있어 쓰지 않는다)
async function decideFps(c, { try120 = true, signal = null } = {}) {
  if (runCap < 60) return { ...chooseFpsMode({ want: false }), why120: '' };
  let capsMax, actual;
  try { const k = c.track.getCapabilities ? c.track.getCapabilities() : {}; capsMax = k.frameRate && k.frameRate.max; } catch (_) {}
  try { actual = c.track.getSettings().frameRate; } catch (_) {}
  const probe = capsMax >= 60 && actual >= 50 ? await probeH264(c.video.videoWidth, c.video.videoHeight) : null;
  const r = chooseFpsMode({ want: true, capsMax, actual, enc: !!probe, dec: !!probe });
  const base = { ...r, probe };
  // 120: 60이 되는 기기에서만 카메라를 올려 보고, 안 되면 60 설정으로 되돌린다
  if (!try120) return { ...base, why120: 'restore' };
  const pre = pre120({ cap: userCap, mode60: r.mode, capsMax, width: c.video.videoWidth, height: c.video.videoHeight, screenHz: rafMeter.hz,
    hasProcessor: typeof MediaStreamTrackProcessor === 'function', fell: runCap < 120, saved: saved120 });
  if (!pre.go) return { ...base, why120: pre.why };
  const up = await raiseCameraFps(c, 120, judge120Camera);
  let why = up.why, restored = up.restored;
  if (up.ok) {
    // getSettings만 믿지 않고 링에 쌓기 전에 실제 받은 장수로 잰다(120이라 알리고 80만 주는 카메라)
    await new Promise((res) => setTimeout(res, 300));
    if (signal && signal.aborted) return { ...base, why120: 'stopped' };
    const m = measured120(await countCameraFrames(c, 1500, pre.source === 'processor', signal));
    const probe120 = m.ok ? await probeH264(c.video.videoWidth, c.video.videoHeight, 120, { codecs: CODECS_120, bitrate: P120.bitrate }) : null;
    if (probe120) return { mode: 120, why: 'ok', why120: 'ok', probe: probe120, source: pre.source, measured: m.fps };
    why = m.ok ? 'encoder' : 'cam_measured';
    restored = await restoreCameraFps(c);
  }
  // 60 설정으로 깨끗이 돌아오지 않았으면 카메라를 닫고 처음처럼(60으로) 다시 연다
  if (!restoredOk({ before: up.before, restored })) return { ...base, why120: why, reopen: true };
  return { ...base, why120: why };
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
const engineGen = createGeneration();
let engineAbort = null;
async function openEngine() {
  stopEngine();
  const my = engineGen.bump();
  const ac = new AbortController(); engineAbort = ac;
  const alive = () => engineGen.isCurrent(my);
  try {
    await openEngineRun(alive, ac.signal);
  } catch (e) {
    if (alive()) throw e; // 그사이 멈췄거나 새 시작이 왔으면 오류 화면 없이 끝낸다
  }
}
// 그사이 stopEngine(숨김)이나 새 시작이 오면 방금 연 카메라를 닫고 조용히 끝낸다(숨긴 동안 카메라가 켜진 채 남지 않게)
async function openEngineRun(alive, signal) {
  ring.clear(); poseRing.clear(); dispJpeg.reset(); dispH264.reset(); memGuard.reset(); paceClock.reset();
  const try60 = runCap >= 60;
  const onEnded = () => { if (started && document.visibilityState === 'visible') restartAfterStall(); };
  const take = async (fps) => {
    const c = await openCamera({ facing: settings.facing, fps });
    if (!alive()) { closeCamera(c); return null; }
    cam = c; // 이제부터는 stopEngine이 닫는다
    c.track.addEventListener('ended', onEnded);
    return c;
  };
  let c = await take(try60 ? 60 : 30);
  if (!c) return;
  let fm = await decideFps(c, { try120: !no120Run, signal });
  if (!alive()) return;
  if (fm.reopen) {
    no120Run = true;
    closeCamera(c); cam = null;
    c = await take(60);
    if (!c) return;
    fm = { ...(await decideFps(c, { try120: false })), why120: fm.why120 };
    if (!alive()) return;
  }
  if (fm.why120 === 'cam_measured') remember120('cam_measured');
  fpsMode = fm.mode; fpsWhy = fm.why; why120 = fm.why120 || ''; fpsSrc = fm.source || '';
  curP = fpsParams(fpsMode);
  if (fpsMode < 60 && try60) {
    try { await c.track.applyConstraints({ frameRate: { ideal: 30 } }); } catch (_) { /* 60으로 와도 박자가 30으로 솎음 */ }
    if (!alive()) return;
  }
  if (fpsMode >= 60) {
    ring = new FrameRing({ keepMs: 65000, keyAligned: true });
    pacer = fpsMode === 120 ? pacer120 : pacer60; pacer.reset();
    disp = dispH264; disp.configure({ gop: curP.gop, held: curP.heldMax }); disp.setSource(ring);
    cap = startH264Capture({ video: c.video, ring, pacer, paceClock, config: fm.probe, onFatal: (e) => fallbackFps('encoder', e),
      gop: curP.gop, busyQ: curP.busyQ, track: fpsSrc === 'processor' ? c.track : null });
  } else {
    if (ring.keyAligned) ring = new FrameRing({ keepMs: 65000 });
    pacer = pacer30; pacer.reset();
    disp = dispJpeg;
    cap = startCapture({ video: c.video, ring, pacer, maxSide: Math.min(sideCap, QUALITY_SIDE[settings.quality]), quality: 0.7, paceClock });
  }
  if (try60) analytics.track('fps_mode', { mode: fpsMode, why: fpsWhy, codec: fm.probe ? fm.probe.codec : '', why120, cap: userCap, src: fpsSrc, hz: Math.round(rafMeter.hz) });
  running = true;
  startedAt = performance.now();
  fpsGuard = createLowFpsGuard({ minFps: curP.guardMin || P60.guardMin, holdMs: 10000, warmupMs: 5000 });
  restartGuards(startedAt);
  $('camErr').hidden = true; // 앞서 뜬 오류 화면이 있으면 정상 시작으로 지운다
  // 스토어 앱은 앱 쪽(expo-keep-awake)이 화면을 켜 둔다
  wakeMode = shell ? 'app' : await keepAwake();
  if (wakeMode === 'none') toast(t('wakeFail'), 6000);
}
// 저속 감시를 처음부터(시작·되돌려보기 닫을 때). 되돌려보기 동안은 감시하지 않는다
function restartGuards(now) { fpsGuard.start(now); decodeGuard.start(now); }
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
  engineGen.bump(); // 진행 중인 시작은 낡은 것이 된다
  if (engineAbort) { engineAbort.abort(); engineAbort = null; }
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
  rafMeter.push(now);
  const dt = Math.min(200, now - lastTick);
  lastTick = now;
  const mirror = effectiveMirror(settings);
  if (review) {
    review.tick(dt);
    disp.show(review.current(), { mirror, ahead: review.playing ? (curP.ahead || 3) : 0 });
    drawPoseOverlay(mirror);
    renderReview();
  } else if (running) {
    const delayMs = settings.delaySec * 1000;
    const frame = ring.frameAt(now - delayMs);
    disp.show(frame, { mirror, ahead: curP.ahead || 3 });
    drawPoseOverlay(mirror);
    lagMs = frame ? now - frame.t : null;
    // 120: 보여 줄 프레임보다 그려진 프레임이 0.25초 넘게 늦은 상태가 10초 이어지면(해독이 못 따라감) 60으로
    if (fpsMode === 120 && decodeGuard.check(now, !!frame && disp.shownT !== null && frame.t - disp.shownT > 250)) fallbackFps('decode_slow', null, pacer.stats(now).fps);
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
      // 60 방식인데 저장이 10초 넘게 50fps 아래면(덜 주는 카메라·열로 느려짐) 이번 실행은 30으로, 120 방식은 100 아래면 60으로
      // 되돌려보기 중엔 보지 않는다(닫을 때 감시를 새로 시작)
      if (!review && fpsMode >= 60 && runCap >= fpsMode && fpsGuard.check(now, f)) fallbackFps('low_fps', null, f);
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
    analytics.track('perf', { fps_mode: fpsMode, fell30: force30, fell60, hz: Math.round(rafMeter.hz), pose: settings.pose, pose_ms: pose ? Math.round(pose.msAvg * 10) / 10 : null, pose_n: poseN, pose_found: poseN ? Math.round((poseFound * 100) / poseN) : null, clock: pc.mode, cb_n: pc.calls, cb_kept: capNow - lastCaptured, cb_gap_max: Math.round(pc.gapMax), cb_fps_min: Math.round(pc.fpsMin * 10) / 10, fps: Math.round(st.fps * 10) / 10, enc_ms: Math.round(st.encodeMs), enc_recent_ms: Math.round(st.encRecentMs), enc_max_ms: Math.round(st.encMaxMs), draw_ms: Math.round(disp.drawMs), draws: drawsNow - lastDraws, skip: st.skippedBusy, fps_min: win.fpsMin === Infinity ? 0 : Math.round(win.fpsMin * 10) / 10, gap_max: Math.round(win.gapMax), slow: win.slow, mb_min: win.mbMin === Infinity ? 0 : Math.round(win.mbMin), mb_max: Math.round(win.mbMax), prune_max: pr.maxDrop, prune_ms: Math.round(pr.maxMs * 10) / 10, pruned: pr.dropped, stalls: stallCount, mb: Math.round(ring.bytes / 1e6), frames: ring.length, side: cap ? Math.max(cap.size.w, cap.size.h) : 0, quality: settings.quality, review: !!review });
    lastDraws = drawsNow; lastCaptured = capNow; poseN = 0; poseFound = 0;
    win = { gapMax: 0, slow: 0, fpsMin: Infinity, mbMin: Infinity, mbMax: 0, sampleAt: 0 };
  }
  if (settings.diag && running) {
    const st = pacer.stats(now);
    $('diag').textContent = `${st.fps.toFixed(1)} fps · skip ${st.skippedBusy} · enc ${st.encRecentMs.toFixed(1)}(max ${st.encMaxMs.toFixed(0)})ms\n` +
      `lag ${lagMs === null ? '–' : Math.round(lagMs)}ms · ${(ring.bytes / 1e6).toFixed(1)}MB · ${ring.length}f\n` +
      `${fpsMode}fps(${fpsWhy}${fell60 ? ',fell60' : ''}${force30 ? ',fell30' : ''}${why120 && fpsMode !== 120 ? ',120:' + why120 : ''}) hz ${rafMeter.hz.toFixed(0)}${pose && settings.pose ? ` pose ${pose.msAvg.toFixed(0)}ms` : ''} ${cap ? cap.mode : ''} ${cap ? cap.size.w + 'x' + cap.size.h : ''} · wake ${wakeMode} · stall ${stallCount}`;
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
// 스토어 앱은 이미 전체 화면이라 전체 화면 줄을 숨긴다
if (shell) $('sFull').closest('.setrow').hidden = true;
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
  openLayer('review', () => { review = null; reviewFrames = null; reviewPoses = null; disp.reset(); if (disp === dispH264) disp.setSource(ring); $('review').hidden = true; $('main').hidden = false; restartGuards(performance.now()); });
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
  get fell60() { return fell60; },
  get why120() { return why120; },
  get saved120() { return saved120; },
  get no120Run() { return no120Run; },
  get fpsSrc() { return fpsSrc; },
  get userCap() { return userCap; },
  get runCap() { return runCap; },
  get screenHz() { return rafMeter.hz; },
  get capMode() { return cap ? cap.mode : ''; },
  get capSize() { return cap ? cap.size : null; },
  get pacerStats() { return pacer.stats(performance.now()); },
  get camSettings() { try { return cam ? cam.track.getSettings() : null; } catch (_) { return null; } },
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
