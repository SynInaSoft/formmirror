// 카메라 열기 + JPEG 캡처 루프 (브라우저 전용)

export async function openCamera({ facing = 'environment' } = {}) {
  const base = { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } };
  // 1) 최소 30fps를 요구해 어두울 때 카메라가 노출을 늘리려 15fps로 내려가는 것을 막는다
  // 2) 기기가 못 맞추면 30fps 희망만 3) 그래도 안 되면 아무 카메라
  const tries = [
    { ...base, frameRate: { ideal: 30, min: 30 } },
    { ...base, frameRate: { ideal: 30 } },
    true,
  ];
  let stream, minFps = false;
  for (let i = 0; i < tries.length; i++) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: tries[i], audio: false });
      minFps = i === 0;
      break;
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e;
      if (i === tries.length - 1) throw e;
    }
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
  return { video, stream, track, minFps, settings: track && track.getSettings ? track.getSettings() : {} };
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
export function startCapture({ video, ring, pacer, maxSide = 640, quality = 0.7, onFrame, camMeter }) {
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
    const cb = (_now, md) => { if (camMeter && md) camMeter.frame(md.mediaTime, md.presentedFrames); handle(md && Number.isFinite(md.mediaTime) ? md.mediaTime * 1000 : undefined); if (running) video.requestVideoFrameCallback(cb); };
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
