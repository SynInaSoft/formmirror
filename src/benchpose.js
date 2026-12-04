// bench 전용: MediaPipe 자세 인식(0.10.21, lite) 속도 시험. 앱 화면에는 넣지 않는다(재원님 12-04 「모두 추천대로」).
// 계산은 기기 안에서만(모델·WASM은 같은 주소 vendor/에서 받음). 영상·결과를 밖으로 보내지 않는다.
import { FrameRing } from './core/ring.js';
import { createPacer } from './core/pacing.js';
import { startCapture } from './capture.js';

const BASE = new URL('../vendor/mediapipe-0.10.21/', import.meta.url).href;
const LINKS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

async function createLandmarker(vision, delegate) {
  return vision.PoseLandmarker.createFromOptions(await vision.FilesetResolver.forVisionTasks(`${BASE}wasm`), {
    baseOptions: { modelAssetPath: `${BASE}pose_landmarker_lite.task`, delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
}

function drawPose(canvas, video, lm) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(video, 0, 0, w, h);
  if (!lm) return;
  ctx.lineWidth = Math.max(3, w / 200);
  ctx.strokeStyle = '#3ecf6e'; ctx.fillStyle = '#ffd23f';
  for (const [a, b] of LINKS) {
    ctx.beginPath(); ctx.moveTo(lm[a].x * w, lm[a].y * h); ctx.lineTo(lm[b].x * w, lm[b].y * h); ctx.stroke();
  }
  for (let i = 11; i < lm.length; i++) { ctx.beginPath(); ctx.arc(lm[i].x * w, lm[i].y * h, ctx.lineWidth * 1.5, 0, Math.PI * 2); ctx.fill(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) 자세 계산만 연달아(최대 속도) 2) 30fps 딜레이 저장과 함께 초당 10번
export async function runPose({ cam, canvas, ms = 30000, onLive }) {
  const out = { note: '' };
  const t0 = performance.now();
  const vision = await import(`${BASE}vision_bundle.mjs`);
  let lmk = null;
  try { lmk = await createLandmarker(vision, 'GPU'); out.delegate = 'GPU'; }
  catch (e) { lmk = await createLandmarker(vision, 'CPU'); out.delegate = 'CPU'; out.note = `GPU 안 됨(${(e && e.message) || e})`.slice(0, 80); }
  out.loadMs = performance.now() - t0;
  const video = cam.video;
  const half = ms / 2;

  // 1단계: 계산만
  let n = 0, sum = 0, max = 0, found = 0, lastTs = 0;
  let a0 = performance.now();
  while (performance.now() - a0 < half) {
    await new Promise((r) => requestAnimationFrame(r));
    const ts = Math.max(lastTs + 1, performance.now()); lastTs = ts;
    const s = performance.now();
    const r = lmk.detectForVideo(video, ts);
    const d = performance.now() - s;
    n++; sum += d; if (d > max && n > 3) max = d;
    const lm = r.landmarks && r.landmarks[0];
    if (lm) found++;
    if (n % 3 === 0) drawPose(canvas, video, lm);
    onLive && onLive(`자세 1/2 계산만 · ${(sum / n).toFixed(1)}ms · ${Math.ceil((half - (performance.now() - a0)) / 1000)}초 남음`);
  }
  out.aloneMs = sum / n; out.aloneMaxMs = max; out.aloneHz = (n * 1000) / (performance.now() - a0); out.foundPct = (found * 100) / n;

  // 2단계: 30fps JPEG 딜레이 저장 + 자세 초당 10번(앱에 넣을 때의 모양)
  const ring = new FrameRing({ keepMs: 65000 });
  const pacer = createPacer({ minIntervalMs: 33 });
  const cap = startCapture({ video, ring, pacer, maxSide: 640, quality: 0.7 });
  n = 0; sum = 0; max = 0;
  const b0 = performance.now();
  let next = b0;
  while (performance.now() - b0 < half) {
    await sleep(Math.max(0, next - performance.now()));
    next += 100;
    const ts = Math.max(lastTs + 1, performance.now()); lastTs = ts;
    const s = performance.now();
    const r = lmk.detectForVideo(video, ts);
    const d = performance.now() - s;
    n++; sum += d; if (d > max && n > 3) max = d;
    drawPose(canvas, video, r.landmarks && r.landmarks[0]);
    onLive && onLive(`자세 2/2 저장과 함께 · 저장 ${pacer.stats(performance.now()).fps.toFixed(1)}fps · ${Math.ceil((half - (performance.now() - b0)) / 1000)}초 남음`);
  }
  cap.stop();
  const dur = (performance.now() - b0) / 1000;
  const st = pacer.stats();
  const tried = st.captured + st.skippedBusy;
  out.withMs = sum / n; out.withMaxMs = max; out.withHz = n / dur;
  out.capFps = st.captured / dur; out.capSkipPct = tried ? (st.skippedBusy * 100) / tried : 0; out.encMs = st.encodeMs;
  out.memMB = performance.memory ? performance.memory.usedJSHeapSize / 1e6 : NaN;
  try { lmk.close(); } catch (_) {}
  return out;
}
