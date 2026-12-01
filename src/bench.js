import { FrameRing } from './core/ring.js';
import { createPacer } from './core/pacing.js';
import { openCamera, startCapture } from './capture.js';
import { createDisplay } from './display.js';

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

$('bCopy').onclick = async () => {
  const txt = $('out').value;
  try { await navigator.clipboard.writeText(txt); $('live').textContent = '복사됨'; }
  catch (_) { $('out').select(); document.execCommand('copy'); $('live').textContent = '복사됨'; }
};

window.__bench = { results };
