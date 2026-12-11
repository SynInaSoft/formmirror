// 카메라 열기 + JPEG 캡처 루프 (브라우저 전용)

export async function openCamera({ facing = 'environment', fps = 30 } = {}) {
  const want = { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: fps } };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: want, audio: false });
  } catch (e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e;
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.autoplay = true;
  // display:none 이면 iOS가 프레임을 멈출 수 있어 아주 작게 둔다
  video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;';
  document.body.appendChild(video);
  video.srcObject = stream;
  await video.play();
  if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  const track = stream.getVideoTracks()[0];
  return { video, stream, track, want, settings: track && track.getSettings ? track.getSettings() : {} };
}

const camSettings = (track) => { try { return track.getSettings() || {}; } catch (_) { return {}; } };
// 열린 카메라의 fps를 올려 본다(120 방식). judge({ before, after })가 안 된다고 하면 처음 요청(60)으로 되돌린다.
// 해상도는 처음 요청 그대로 두고 fps만 올린다(facingMode는 열린 트랙에 다시 주지 않음).
export async function raiseCameraFps(cam, fps, judge) {
  const base = { width: cam.want.width, height: cam.want.height };
  const before = camSettings(cam.track);
  try { await cam.track.applyConstraints({ ...base, frameRate: { ideal: fps } }); } catch (_) { return { ok: false, why: 'cam_apply', before, after: before, restored: before }; }
  const after = camSettings(cam.track);
  const j = judge({ before, after });
  const restored = j.ok ? null : await restoreCameraFps(cam);
  return { ...j, before, after, restored };
}
// 처음 요청(해상도·fps)으로 되돌리고 그 뒤 설정을 돌려준다
export async function restoreCameraFps(cam) {
  try { await cam.track.applyConstraints({ width: cam.want.width, height: cam.want.height, frameRate: cam.want.frameRate }); } catch (_) {}
  return camSettings(cam.track);
}

export function closeCamera(cam) {
  if (!cam) return;
  cam.stream.getTracks().forEach((t) => t.stop());
  cam.video.srcObject = null;
  cam.video.remove();
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    if (c.convertToBlob) return c;
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function toJpeg(canvas, quality) {
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: 'image/jpeg', quality });
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob null'))), 'image/jpeg', quality));
}

// 카메라 프레임마다 pacer에게 묻고, 쌓을 프레임은 축소→JPEG→ring에 넣는다.
export function startCapture({ video, ring, pacer, maxSide = 640, quality = 0.7, onFrame, paceClock }) {
  let running = true;
  let busy = false;
  let side = maxSide;
  let canvas = null, ctx = null, cw = 0, ch = 0;
  let timer = null;

  function ensureCanvas() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return false;
    const s = Math.min(1, side / Math.max(vw, vh));
    const w = Math.round(vw * s), h = Math.round(vh * s);
    if (!canvas || w !== cw || h !== ch) {
      canvas = makeCanvas(w, h);
      canvas.width = w; canvas.height = h;
      ctx = canvas.getContext('2d');
      cw = w; ch = h;
    }
    return true;
  }

  function handle(paceT) {
    if (!running) return;
    const t = performance.now();
    if (!pacer.shouldCapture(typeof paceT === 'number' ? paceT : t, busy)) return;
    if (!ensureCanvas()) return;
    busy = true;
    ctx.drawImage(video, 0, 0, cw, ch);
    if (onFrame) { try { onFrame(canvas, t); } catch (_) { /* 미디어파이프 자리 */ } }
    toJpeg(canvas, quality).then((blob) => {
      const done = performance.now();
      if (running) {
        ring.push(t, blob);
        ring.prune(t, 4); // 한 장 넣을 때 최대 4장만 지움(몰아 지우기 방지)
        pacer.markDone(done, done - t);
      }
    }).catch(() => {}).finally(() => { busy = false; });
  }

  const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  if (hasRVFC) {
    const cb = (now, md) => { handle(paceClock ? paceClock.tick(typeof now === 'number' ? now : performance.now(), md && md.mediaTime) : undefined); if (running) video.requestVideoFrameCallback(cb); };
    video.requestVideoFrameCallback(cb);
  } else {
    timer = setInterval(handle, 33);
  }

  return {
    mode: hasRVFC ? 'rvfc' : 'interval',
    stop() { running = false; if (timer) clearInterval(timer); },
    setMaxSide(n) { side = n; },
    get size() { return { w: cw, h: ch }; },
  };
}

// 카메라가 실제로 주는 장수를 ms 동안 센다(링에 쌓기 전, 120 판정용). useProcessor면 트랙 복제본을
// MediaStreamTrackProcessor로 읽고(복제본만 멈춤), 아니면 video의 rVFC 횟수를 센다.
// signal(AbortSignal)이 끊기면(화면 숨김·새 시작) 곧바로 멈추고 복제본도 끈다.
export async function countCameraFrames(cam, ms, useProcessor, signal = null) {
  const t0 = performance.now();
  if (signal && signal.aborted) return { frames: 0, ms: 0 };
  if (useProcessor && typeof MediaStreamTrackProcessor === 'function') {
    const tr = cam.track.clone();
    const rd = new MediaStreamTrackProcessor({ track: tr }).readable.getReader();
    let n = 0;
    const stop = () => { rd.cancel().catch(() => {}); tr.stop(); };
    const stopAt = setTimeout(stop, ms);
    if (signal) signal.addEventListener('abort', stop, { once: true });
    try {
      for (;;) { const r = await rd.read(); if (r.done) break; r.value.close(); n++; }
    } catch (_) { /* 취소 */ }
    clearTimeout(stopAt);
    if (signal) signal.removeEventListener('abort', stop);
    tr.stop();
    return { frames: n, ms: performance.now() - t0 };
  }
  let n = 0;
  await new Promise((resolve) => {
    const cb = () => { n++; if (performance.now() - t0 < ms && !(signal && signal.aborted)) cam.video.requestVideoFrameCallback(cb); else resolve(); };
    cam.video.requestVideoFrameCallback(cb);
    setTimeout(resolve, ms + 500);
    if (signal) signal.addEventListener('abort', resolve, { once: true });
  });
  return { frames: n, ms: performance.now() - t0 };
}
