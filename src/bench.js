import { FrameRing } from './core/ring.js';
import { createPacer } from './core/pacing.js';
import { openCamera, startCapture, raiseCameraFps } from './capture.js';
import { createDisplay } from './display.js';
import { probeH264, startH264Capture, createH264Display } from './h264.js';
import { createPaceClock } from './core/paceclock.js';
import { fpsParams, pre120, judge120Camera, CODECS_120 } from './core/fpsmode.js';
import { createRateMeter } from './core/ratemeter.js';

const $ = (id) => document.getElementById(id);
const RUN_MS = 30000;
const results = [];
let cam = null;

const fmt = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '–');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function verdict(fps, skipPct) { return fps >= 28 && skipPct <= 5; }

function addRow(r) {
  results.push(r);
  const tr = document.createElement('tr');
  const ok = r.pass;
  tr.innerHTML = `<td>${r.name}</td><td>${fmt(r.fps)}</td><td>${fmt(r.skipPct)}%</td><td>${fmt(r.encodeMs)}</td><td>${fmt(r.mbPerMin)}</td><td class="${ok ? 'ok' : 'bad'}">${ok ? '합격' : '불합격'}</td>`;
  $('tbl').tBodies[0].appendChild(tr);
  renderOut();
}

function renderOut() {
  const s = cam ? cam.settings : {};
  const lines = [
    `폼 미러 30fps 시험 ${new Date().toISOString()}`,
    `UA: ${navigator.userAgent}`,
    `카메라: ${s.width || '?'}x${s.height || '?'} @${s.frameRate || '?'}fps`,
    `카메라 최대: ${(() => { try { const c = cam && cam.track && cam.track.getCapabilities ? cam.track.getCapabilities() : {}; return `${c.width ? c.width.max : '?'}x${c.height ? c.height.max : '?'} @${c.frameRate ? c.frameRate.max : '?'}fps`; } catch (_) { return '?'; } })()}`,
    ...results.map((r) => `${r.name}: fps ${fmt(r.fps)} / 건너뜀 ${fmt(r.skipPct)}% / 처리 ${fmt(r.encodeMs)}ms / ${fmt(r.mbPerMin)}MB/분 / ${r.pass ? '합격' : '불합격'}${r.note ? ' / ' + r.note : ''}`),
  ];
  $('out').value = lines.join('\n');
}

// 방식 A: JPEG 링버퍼
async function runJpeg(side, ms, onMinute) {
  const ring = new FrameRing({ keepMs: 65000 });
  const pacer = createPacer({ minIntervalMs: 33 });
  const disp = createDisplay($('view'));
  const cap = startCapture({ video: cam.video, ring, pacer, maxSide: side, quality: 0.7 });
  const t0 = performance.now();
  let bytesTotal = 0, lastNewest = null, perMin = [], minStart = t0, minCount = 0;
  while (performance.now() - t0 < ms) {
    await sleep(250);
    const now = performance.now();
    const st = pacer.stats(now);
    // 지난 확인 이후 새로 들어온 프레임 크기 합
    const fresh = ring.snapshot(lastNewest === null ? -Infinity : lastNewest + 0.001, Infinity);
    for (const f of fresh) { bytesTotal += f.blob.size; minCount++; }
    if (ring.newestT !== null) lastNewest = ring.newestT;
    disp.show(ring.frameAt(now - 1000));
    $('live').textContent = `JPEG ${side}px · ${fmt(st.fps)} fps · ${Math.ceil((ms - (now - t0)) / 1000)}초 남음`;
    if (now - minStart >= 60000) {
      perMin.push((minCount * 1000) / (now - minStart));
      onMinute && onMinute(perMin);
      minStart = now; minCount = 0;
    }
  }
  cap.stop();
  const dur = (performance.now() - t0) / 1000;
  const st = pacer.stats();
  const fps = st.captured / dur;
  const tried = st.captured + st.skippedBusy;
  const skipPct = tried ? (st.skippedBusy * 100) / tried : 0;
  return { fps, skipPct, encodeMs: st.encodeMs, mbPerMin: (bytesTotal / 1e6) * (60 / dur), perMin, mode: cap.mode };
}

// 방식 B: WebCodecs H.264 (지원 기기만)
async function runWebCodecs(ms) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const w = cam.video.videoWidth, h = cam.video.videoHeight;
  const config = { codec: 'avc1.42001f', width: w & ~1, height: h & ~1, bitrate: 2_500_000, framerate: 30, latencyMode: 'realtime' };
  let sup;
  try { sup = await VideoEncoder.isConfigSupported(config); } catch (_) { sup = { supported: false }; }
  if (!sup.supported) return { unsupported: true };
  let chunks = 0, bytes = 0, encSum = 0, encN = 0, skipped = 0, frames = 0;
  const startTimes = new Map();
  const enc = new VideoEncoder({
    output: (chunk) => {
      chunks++; bytes += chunk.byteLength;
      const st = startTimes.get(chunk.timestamp);
      if (st !== undefined) { encSum += performance.now() - st; encN++; startTimes.delete(chunk.timestamp); }
    },
    error: () => {},
  });
  enc.configure(config);
  const pacer = createPacer({ minIntervalMs: 33 });
  const t0 = performance.now();
  let running = true;
  const onFrame = () => {
    if (!running) return;
    const t = performance.now();
    const busy = enc.encodeQueueSize > 2;
    if (pacer.shouldCapture(t, busy)) {
      const ts = Math.round((t - t0) * 1000);
      try {
        const vf = new VideoFrame(cam.video, { timestamp: ts });
        startTimes.set(ts, t);
        enc.encode(vf, { keyFrame: frames % 30 === 0 });
        vf.close();
        frames++;
      } catch (_) { skipped++; }
    }
    if (running) cam.video.requestVideoFrameCallback(onFrame);
  };
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return { unsupported: true };
  cam.video.requestVideoFrameCallback(onFrame);
  while (performance.now() - t0 < ms) {
    await sleep(250);
    $('live').textContent = `WebCodecs H.264 · ${fmt((chunks * 1000) / (performance.now() - t0))} fps · ${Math.ceil((ms - (performance.now() - t0)) / 1000)}초 남음`;
  }
  running = false;
  try { await enc.flush(); } catch (_) {}
  enc.close();
  const dur = (performance.now() - t0) / 1000;
  const st = pacer.stats();
  const tried = st.captured + st.skippedBusy;
  return {
    fps: chunks / dur,
    skipPct: tried ? ((st.skippedBusy + skipped) * 100) / tried : 0,
    encodeMs: encN ? encSum / encN : NaN,
    mbPerMin: (bytes / 1e6) * (60 / dur),
  };
}

// 화면 갱신(rAF) 주사율: 1초 재기
function measureRaf(ms = 1000) {
  const m = createRateMeter();
  return new Promise((resolve) => {
    const t0 = performance.now();
    const f = (now) => { m.push(now); if (now - t0 >= ms) resolve(m.hz); else requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
}

// 방식 B 60·120fps: 앱의 60·120 방식과 같은 부품(압축 → 링 → 1초 딜레이 해독·그리기)
async function runHigh(fps, ms, { withPose = false } = {}) {
  if (cam) { cam.stream.getTracks().forEach((t) => t.stop()); cam.video.remove(); cam = null; }
  cam = await openCamera({ facing: 'environment', fps: 60 });
  renderOut();
  const P = fpsParams(fps);
  const rafHz0 = await measureRaf();
  let capsMax, actual;
  try { capsMax = cam.track.getCapabilities().frameRate.max; } catch (_) {}
  try { actual = cam.track.getSettings().frameRate; } catch (_) {}
  const base = { capsMax, actual, rafHz: rafHz0 };
  if (!(capsMax >= 60)) return { ...base, note: `카메라 최대 ${capsMax || '?'}fps라 60 안 됨` };
  let probe, source = '';
  if (fps === 120) {
    const pre = pre120({ cap: 120, mode60: 60, capsMax, width: cam.video.videoWidth, height: cam.video.videoHeight, screenHz: rafHz0, hasProcessor: typeof MediaStreamTrackProcessor === 'function' });
    if (!pre.go) return { ...base, note: `120 안 함(${pre.why})` };
    const up = await raiseCameraFps(cam, 120, judge120Camera);
    base.actual = up.after && up.after.frameRate;
    if (!up.ok) return { ...base, note: `카메라 120 안 됨(${up.why}, ${up.after.width}x${up.after.height}@${up.after.frameRate})` };
    source = pre.source;
    probe = await probeH264(cam.video.videoWidth, cam.video.videoHeight, 120, { codecs: CODECS_120, bitrate: P.bitrate });
    if (!probe) return { ...base, note: 'H.264 120fps(레벨 4.2) 압축·해독 지원 안 됨' };
  } else {
    probe = await probeH264(cam.video.videoWidth, cam.video.videoHeight);
    if (!probe) return { ...base, note: 'H.264 60fps 압축·해독 지원 안 됨' };
  }
  renderOut();
  const ring = new FrameRing({ keepMs: 65000, keyAligned: true });
  const pacer = createPacer({ minIntervalMs: P.intervalMs, tolMs: P.tolMs });
  const paceClock = createPaceClock();
  const raf = createRateMeter();
  let fatal = null;
  const disp = createH264Display($('view'), { onFatal: (e) => { fatal = e; } });
  disp.configure({ gop: P.gop, held: P.heldMax });
  let pose = null, poseN = 0, poseFound = 0, poseMax = 0, poseSum = 0, lastPose = 0;
  if (withPose) {
    $('live').textContent = '자세 모델 받는 중(처음 한 번 약 16MB)';
    const { loadPose } = await import('./pose.js');
    pose = await loadPose();
  }
  disp.setSource(ring);
  const cap = startH264Capture({ video: cam.video, ring, pacer, paceClock, config: probe, onFatal: (e) => { fatal = e; }, gop: P.gop, busyQ: P.busyQ, track: source === 'processor' ? cam.track : null });
  const t0 = performance.now();
  let bytes = 0, lastNewest = null;
  let d0 = null, dStart = 0;
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      raf.push(now);
      disp.show(ring.frameAt(now - 1000), { ahead: P.ahead });
      if (pose && now - lastPose >= 100) {
        lastPose = now;
        const s = performance.now();
        const lm = pose.detect(cam.video);
        const d = performance.now() - s;
        poseN++; poseSum += d; if (poseN > 3 && d > poseMax) poseMax = d; if (lm) poseFound++;
      }
      if (now - t0 > 2000 && d0 === null) { d0 = disp.drawCount; dStart = now; }
      if (now - t0 >= ms || fatal) { resolve(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const iv = setInterval(() => {
      const now = performance.now();
      const fresh = ring.snapshot(lastNewest === null ? -Infinity : lastNewest + 0.0001, Infinity);
      for (const f of fresh) bytes += f.blob.size;
      if (ring.newestT !== null) lastNewest = ring.newestT;
      $('live').textContent = `${fps}fps H.264 · ${fmt(pacer.stats(now).fps)} fps · ${Math.ceil((ms - (now - t0)) / 1000)}초 남음`;
      if (now - t0 >= ms || fatal) clearInterval(iv);
    }, 250);
  });
  const drawFps = d0 === null ? 0 : ((disp.drawCount - d0) * 1000) / (performance.now() - dStart);
  const poseDur = (performance.now() - t0) / 1000;
  cap.stop(); disp.reset();
  if (pose) pose.close();
  const dur = (performance.now() - t0) / 1000;
  const st = pacer.stats();
  const tried = st.captured + st.skippedBusy;
  return {
    fps: st.captured / dur, skipPct: tried ? (st.skippedBusy * 100) / tried : 0, encodeMs: st.encodeMs,
    mbPerMin: (bytes / 1e6) * (60 / dur), drawFps, drawMs: disp.drawMs, codec: probe.codec, actual: base.actual, capsMax, rafHz: raf.hz || rafHz0, capMode: cap.mode,
    note: fatal ? `오류 ${fatal.name || fatal}` : '',
    pose: pose ? { delegate: pose.delegate, ms: poseN ? poseSum / poseN : NaN, max: poseMax, hz: poseN / poseDur, foundPct: poseN ? (poseFound * 100) / poseN : 0 } : null,
  };
}

async function ensureCam() {
  if (cam) return;
  cam = await openCamera({ facing: 'environment' });
  try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch (_) {}
  renderOut();
}

$('bStart').onclick = async () => {
  $('bStart').disabled = true;
  try {
    await ensureCam();
    for (const side of [640, 960]) {
      const r = await runJpeg(side, RUN_MS);
      addRow({ name: `A JPEG ${side}px (${r.mode})`, ...r, pass: verdict(r.fps, r.skipPct) });
    }
    const b = await runWebCodecs(RUN_MS);
    if (!b || b.unsupported) addRow({ name: 'B WebCodecs H.264', fps: NaN, skipPct: NaN, encodeMs: NaN, mbPerMin: NaN, pass: false, note: '지원 안 됨' });
    else addRow({ name: 'B WebCodecs H.264 720p', ...b, pass: verdict(b.fps, b.skipPct) });
    $('live').textContent = '빠른 시험 끝';
  } catch (e) {
    $('live').textContent = `오류: ${e && e.name ? e.name : e}`;
  }
  $('bSoak').disabled = false; $('bCopy').disabled = false; $('bStart').disabled = false;
};

$('bSoak').onclick = async () => {
  $('bSoak').disabled = true;
  await ensureCam();
  const r = await runJpeg(640, 600000, (perMin) => { $('out').value += `\n분당 fps: ${perMin.map((x) => fmt(x)).join(', ')}`; });
  const last = r.perMin.length ? r.perMin[r.perMin.length - 1] : r.fps;
  addRow({ name: 'A JPEG 640px 10분', ...r, pass: verdict(r.fps, r.skipPct) && last >= 27, note: `분당 ${r.perMin.map((x) => fmt(x)).join(',')}` });
  $('live').textContent = '10분 시험 끝';
  $('bSoak').disabled = false;
};

$('b60').onclick = async () => {
  $('b60').disabled = true;
  try {
    const r = await runHigh(60, RUN_MS);
    if (r.fps === undefined) addRow({ name: 'B H.264 60fps', fps: NaN, skipPct: NaN, encodeMs: NaN, mbPerMin: NaN, pass: false, note: `${r.note} · 화면 rAF ${fmt(r.rafHz, 0)}Hz` });
    else addRow({ name: `B H.264 60fps (${r.codec})`, ...r, pass: r.fps >= 55 && r.skipPct <= 5 && r.drawFps >= 55 && !r.note, note: `화면 ${fmt(r.drawFps)}fps · 그리기 ${fmt(r.drawMs)}ms · 카메라 ${r.actual}/${r.capsMax}fps · 화면 rAF ${fmt(r.rafHz, 0)}Hz${r.note ? ' · ' + r.note : ''}` });
    $('live').textContent = '60fps 시험 끝';
  } catch (e) {
    $('live').textContent = `오류: ${e && e.name ? e.name : e}`;
  }
  $('bCopy').disabled = false; $('b60').disabled = false;
};

// 120fps: 카메라 최대 120급 + (카메라 프레임 직접 읽기 또는 100Hz 이상 화면) + H.264 레벨 4.2일 때만.
// 합격: 저장 110fps 이상·건너뜀 5% 이하·화면은 rAF 주사율(최대 120)의 90% 이상(60Hz 화면이면 약 54)
$('b120').onclick = async () => {
  $('b120').disabled = true;
  try {
    const r = await runHigh(120, RUN_MS);
    if (r.fps === undefined) addRow({ name: 'B H.264 120fps', fps: NaN, skipPct: NaN, encodeMs: NaN, mbPerMin: NaN, pass: false, note: `${r.note} · 카메라 ${r.actual || '?'}/${r.capsMax || '?'}fps · 화면 rAF ${fmt(r.rafHz, 0)}Hz` });
    else {
      const drawNeed = Math.min(r.rafHz || 60, 120) * 0.9;
      addRow({ name: `B H.264 120fps (${r.codec}, ${r.capMode})`, ...r, pass: r.fps >= 110 && r.skipPct <= 5 && r.drawFps >= drawNeed && !r.note,
        note: `화면 ${fmt(r.drawFps)}fps · 그리기 ${fmt(r.drawMs)}ms · 카메라 ${r.actual}/${r.capsMax}fps · 화면 rAF ${fmt(r.rafHz, 0)}Hz${r.note ? ' · ' + r.note : ''}` });
    }
    $('live').textContent = '120fps 시험 끝';
  } catch (e) {
    $('live').textContent = `오류: ${(e && (e.message || e.name)) || e}`.slice(0, 120);
  }
  $('bCopy').disabled = false; $('b120').disabled = false;
};

// 60fps + 자세 함께: 앱에서 둘 다 켰을 때의 모양(60 저장·표시 + 자세 초당 10번)
$('b60Pose').onclick = async () => {
  $('b60Pose').disabled = true;
  try {
    const r = await runHigh(60, RUN_MS, { withPose: true });
    if (r.fps === undefined) addRow({ name: '60fps + 자세', fps: NaN, skipPct: NaN, encodeMs: NaN, mbPerMin: NaN, pass: false, note: r.note });
    else {
      const p = r.pose;
      addRow({ name: `60fps + 자세 (${p.delegate})`, ...r, encodeMs: p.ms, pass: r.fps >= 55 && r.skipPct <= 5 && r.drawFps >= 55 && p.hz >= 9 && !r.note,
        note: `화면 ${fmt(r.drawFps)}fps · 압축 ${fmt(r.encodeMs)}ms · 자세 ${fmt(p.ms)}ms(최대 ${fmt(p.max, 0)}) ${fmt(p.hz)}회/초 · 사람 찾음 ${fmt(p.foundPct, 0)}%${r.note ? ' · ' + r.note : ''}` });
    }
    $('live').textContent = '60fps + 자세 시험 끝';
  } catch (e) {
    $('live').textContent = `오류: ${(e && (e.message || e.name)) || e}`.slice(0, 120);
  }
  $('bCopy').disabled = false; $('b60Pose').disabled = false;
};

// 자세 인식(MediaPipe 0.10.21 lite) 시험: 누를 때만 모델을 받는다(약 16MB)
$('bPose').onclick = async () => {
  $('bPose').disabled = true;
  try {
    await ensureCam();
    $('live').textContent = '자세 모델 받는 중(처음 한 번 약 16MB)';
    const { runPose } = await import('./benchpose.js');
    const r = await runPose({ cam, canvas: $('view'), ms: RUN_MS, onLive: (s) => { $('live').textContent = s; } });
    const pass = r.capFps >= 28 && r.capSkipPct <= 5 && r.withHz >= 9;
    addRow({ name: `자세 인식 lite (${r.delegate})`, fps: r.capFps, skipPct: r.capSkipPct, encodeMs: r.withMs, mbPerMin: NaN, pass,
      note: `준비 ${fmt(r.loadMs / 1000)}초 · 계산만 ${fmt(r.aloneMs)}ms(최대 ${fmt(r.aloneMaxMs, 0)}) ${fmt(r.aloneHz)}회/초 · 사람 찾음 ${fmt(r.foundPct, 0)}% · 저장과 함께 ${fmt(r.withMs)}ms(최대 ${fmt(r.withMaxMs, 0)}) ${fmt(r.withHz)}회/초 · 압축 ${fmt(r.encMs)}ms${Number.isFinite(r.memMB) ? ` · JS 메모리 ${fmt(r.memMB, 0)}MB` : ''}${r.note ? ' · ' + r.note : ''}` });
    $('live').textContent = '자세 시험 끝';
  } catch (e) {
    $('live').textContent = `오류: ${(e && (e.message || e.name)) || e}`.slice(0, 120);
    addRow({ name: '자세 인식 lite', fps: NaN, skipPct: NaN, encodeMs: NaN, mbPerMin: NaN, pass: false, note: `오류 ${(e && (e.message || e.name)) || e}`.slice(0, 120) });
  }
  $('bCopy').disabled = false; $('bPose').disabled = false;
};

$('bCopy').onclick = async () => {
  const txt = $('out').value;
  try { await navigator.clipboard.writeText(txt); $('live').textContent = '복사됨'; }
  catch (_) { $('out').select(); document.execCommand('copy'); $('live').textContent = '복사됨'; }
};

window.__bench = { results };
