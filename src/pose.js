// 자세 인식(MediaPipe tasks-vision 0.10.21, pose lite). 계산은 기기 안에서만, 파일은 같은 주소 vendor/에서.
// 켤 때만 받는다(약 16MB). 서비스 워커가 별도 저장소(fm-mp-0.10.21)에 두어 버전이 바뀌어도 다시 받지 않는다.
export const MP_BASE = new URL('../vendor/mediapipe-0.10.21/', import.meta.url).href;
// 어깨(11)부터: 팔·몸통·다리. 얼굴 점은 그리지 않는다.
export const LINKS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

const WARM_N = 5;

export async function loadPose() {
  const t0 = performance.now();
  const vision = await import(`${MP_BASE}vision_bundle.mjs`);
  const files = await vision.FilesetResolver.forVisionTasks(`${MP_BASE}wasm`);
  const make = (delegate) => vision.PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: `${MP_BASE}pose_landmarker_lite.task`, delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
  let lmk, delegate = 'GPU';
  try { lmk = await make('GPU'); } catch (_) { lmk = await make('CPU'); delegate = 'CPU'; }
  let lastTs = 0, msAvg = 0, n = 0;
  return {
    delegate,
    loadMs: performance.now() - t0,
    get msAvg() { return msAvg; },
    // 지금 카메라 화면에서 자세를 찾아 Float32Array [x,y,...] 또는 null
    detect(video) {
      const ts = Math.max(lastTs + 1, performance.now());
      lastTs = ts;
      const s = performance.now();
      const r = lmk.detectForVideo(video, ts);
      const d = performance.now() - s;
      // 처음 몇 번은 GPU 준비(셰이더 만들기)로 수백 ms~수 초가 걸려 평균에서 뺀다
      n++;
      if (n > WARM_N) msAvg = n === WARM_N + 1 ? d : msAvg * 0.9 + d * 0.1;
      const lm = r.landmarks && r.landmarks[0];
      if (!lm) return null;
      const out = new Float32Array(lm.length * 2);
      for (let i = 0; i < lm.length; i++) { out[i * 2] = lm[i].x; out[i * 2 + 1] = lm[i].y; }
      return out;
    },
    close() { try { lmk.close(); } catch (_) {} },
  };
}

// 겹쳐 그리기 캔버스에 뼈대만. w·h는 아래 영상 캔버스 크기(같은 비율로 겹침)
export function drawSkeleton(canvas, lm, w, h, mirror) {
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!lm) return;
  ctx.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? w : 0, 0);
  const lw = Math.max(3, Math.round(Math.max(w, h) / 180));
  ctx.lineWidth = lw; ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(62,207,110,0.95)';
  ctx.beginPath();
  for (const [a, b] of LINKS) { ctx.moveTo(lm[a * 2] * w, lm[a * 2 + 1] * h); ctx.lineTo(lm[b * 2] * w, lm[b * 2 + 1] * h); }
  ctx.stroke();
  ctx.fillStyle = '#ffd23f';
  for (let i = 11; i <= 28; i++) { ctx.beginPath(); ctx.arc(lm[i * 2] * w, lm[i * 2 + 1] * h, lw * 1.4, 0, Math.PI * 2); ctx.fill(); }
}
