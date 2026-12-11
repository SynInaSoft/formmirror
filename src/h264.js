// 60fps 방식(B): 카메라 프레임 → WebCodecs H.264 압축 → 링버퍼(조각) → 해독 → 캔버스.
// 프레임은 기기 밖으로 나가지 않는다. 지원 안 되는 기기는 부르지 않는다(fpsmode.js 판정).
import { planFeed } from './core/gop.js';
import { fpsParams } from './core/fpsmode.js';

// 60 방식 기본값은 fpsParams(60) 한 곳에서 나온다(키프레임 30장=0.5초, 5Mbps ≈ 65초 40MB, 압축 대기 2장, 보관 12장)
const P60 = fpsParams(60);
export const H264_DEFAULTS = { gop: P60.gop, bitrate: P60.bitrate, busyQ: P60.busyQ, heldMax: P60.heldMax };
export const GOP = H264_DEFAULTS.gop;
const BITRATE = H264_DEFAULTS.bitrate;
const CODECS = ['avc1.42E028', 'avc1.42E020', 'avc1.4D4028', 'avc1.640028']; // 기본 4.0, 3.2, 메인, 하이

const even = (n) => Math.max(2, n & ~1);
function cfgSig(c) {
  let d = '';
  if (c.description) { const u = new Uint8Array(c.description.buffer || c.description, c.description.byteOffset || 0, c.description.byteLength); d = Array.prototype.join.call(u, ','); }
  return `${c.codec}|${c.codedWidth}|${c.codedHeight}|${d}`;
}

// 이 크기·fps로 압축·해독이 되는지. 되면 { enc, dec } 설정, 아니면 null
// 60은 인자 없이(지금 코덱 순서·5Mbps 그대로), 120은 { codecs: CODECS_120(레벨 4.2), bitrate } 를 준다
export async function probeH264(width, height, fps = 60, { codecs = CODECS, bitrate = BITRATE } = {}) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const w = even(width), h = even(height);
  for (const codec of codecs) {
    const enc = { codec, width: w, height: h, bitrate, framerate: fps, latencyMode: 'realtime', avc: { format: 'avc' } };
    try {
      const e = await VideoEncoder.isConfigSupported(enc);
      if (!e.supported) continue;
      const d = await VideoDecoder.isConfigSupported({ codec, codedWidth: w, codedHeight: h, optimizeForLatency: true });
      if (d.supported) return { enc, codec };
    } catch (_) { /* 다음 코덱 */ }
  }
  return null;
}

// startCapture(JPEG)와 같은 모양. ring 항목 = { t, blob: { size, chunk, key, cfg } }
// gop·busyQ 기본값은 60 방식 그대로. track을 주면(120 방식, MediaStreamTrackProcessor가 있는 브라우저)
// 화면 박자에 묶인 rVFC 대신 카메라 프레임을 직접 읽는다(60Hz 화면에서도 120장을 다 받기 위함).
export function startH264Capture({ video, ring, pacer, paceClock, config, onFatal, gop = GOP, busyQ = H264_DEFAULTS.busyQ, track = null }) {
  let running = true;
  let frames = 0;
  let cfg = null, cfgS = '';  // 해독기 설정(출력 메타데이터). 내용이 같으면 같은 객체를 써서 해독기를 다시 만들지 않음
  const startAt = new Map(); // 입력 시각 → 압축 걸린 시간 재기
  const enc = new VideoEncoder({
    output(chunk, meta) {
      if (meta && meta.decoderConfig) { const sig = cfgSig(meta.decoderConfig); if (!cfg || sig !== cfgS) { cfg = { ...meta.decoderConfig, optimizeForLatency: true }; cfgS = sig; } }
      const ts = chunk.timestamp;
      const t = ts / 1000;
      const t0 = startAt.get(ts);
      startAt.delete(ts);
      if (!running || !cfg) return;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const key = chunk.type === 'key';
      ring.push(t, { size: chunk.byteLength, data, key, type: chunk.type, ts, cfg });
      ring.prune(t, 4);
      const done = performance.now();
      pacer.markDone(done, t0 === undefined ? 0 : done - t0);
    },
    error(e) { if (running) { running = false; onFatal && onFatal(e); } },
  });
  enc.configure(config.enc);
  const cw = config.enc.width, ch = config.enc.height;

  function handle(paceT, src) {
    if (!running || enc.state !== 'configured') return;
    const now = performance.now();
    const busy = enc.encodeQueueSize > busyQ;
    if (!pacer.shouldCapture(typeof paceT === 'number' ? paceT : now, busy)) return;
    const ts = Math.round(now * 1000); // µs, 링의 t(ms) = ts/1000 로 정확히 맞춤
    let vf = null;
    try {
      vf = new VideoFrame(src || video, { timestamp: ts });
      startAt.set(ts, now);
      enc.encode(vf, { keyFrame: frames % gop === 0 });
      frames++;
    } catch (_) {
      startAt.delete(ts);
    } finally {
      if (vf) vf.close();
    }
  }

  let reader = null;
  if (track && typeof MediaStreamTrackProcessor === 'function') {
    // 카메라 시각(vf.timestamp, µs)으로 박자를 잰다. 링 시각은 rVFC 경로와 같게 받은 때의 performance.now()
    reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    (async () => {
      while (running) {
        let r;
        try { r = await reader.read(); } catch (_) { break; }
        if (r.done) break;
        const src = r.value;
        try {
          const now = performance.now();
          const mt = typeof src.timestamp === 'number' ? src.timestamp / 1e6 : undefined;
          handle(paceClock ? paceClock.tick(now, mt) : (mt === undefined ? now : mt * 1000), src);
        } finally { src.close(); }
      }
    })();
  } else {
    const cb = (now, md) => {
      if (!running) return;
      handle(paceClock ? paceClock.tick(typeof now === 'number' ? now : performance.now(), md && md.mediaTime) : undefined);
      if (running) video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
  }

  return {
    mode: reader ? 'h264p' : 'h264',
    stop() { running = false; if (reader) { try { reader.cancel().catch(() => {}); } catch (_) {} } try { enc.close(); } catch (_) {} },
    setMaxSide() { /* 60 방식은 조각이 작아(65초 약 40MB) 화질을 낮추지 않는다 */ },
    get size() { return { w: cw, h: ch }; },
  };
}

// createDisplay(JPEG)와 같은 모양: show(frame, { mirror }). 어느 저장소의 프레임인지는 setSource로.
export function createH264Display(canvas, { onFatal } = {}) {
  const ctx = canvas.getContext('2d');
  let store = null;
  let dec = null, decCfg = null;
  let fed = null;              // { firstT, lastT } 이번 해독 묶음
  let drawFromT = -Infinity;   // 다시 시작했을 때 이 시각 앞 결과는 버림(깜빡임 방지)
  let wantT = null, wantMirror = false;
  let held = [];               // 해독됐지만 아직 보여 줄 때가 아닌 프레임(시각 오름차순)
  let shownT = null, shownMirror = null;
  let drawMs = 0, drawN = 0, errors = 0;
  let gen = 0;
  let outT = -Infinity;        // 이번 해독 묶음에서 마지막으로 나온 시각(그 앞 프레임은 이미 닫혔을 수 있음)
  let maxSkip = GOP * 2, heldMax = H264_DEFAULTS.heldMax; // 60 방식 값. 120은 configure로 바꾼다

  function closeHeld(beforeT = Infinity) {
    while (held.length && held[0].t < beforeT) { try { held.shift().vf.close(); } catch (_) {} }
  }
  function clear() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shownT = null;
  }
  function paint(item, mirror) {
    const t0 = performance.now();
    const vf = item.vf;
    const w = vf.displayWidth, h = vf.displayHeight;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? w : 0, 0);
    ctx.drawImage(vf, 0, 0, w, h);
    shownT = item.t; shownMirror = mirror;
    const ms = performance.now() - t0;
    drawMs = drawN ? drawMs * 0.9 + ms * 0.1 : ms; drawN++;
  }
  // 보여 줄 시각(wantT) 이하에서 가장 새 프레임을 그리고 그보다 오래된 것은 닫는다
  function present() {
    if (wantT === null) return;
    let pick = -1;
    for (let i = 0; i < held.length && held[i].t <= wantT; i++) pick = i;
    if (pick < 0) return;
    const item = held[pick];
    if (item.t !== shownT || wantMirror !== shownMirror) paint(item, wantMirror);
    closeHeld(item.t);
  }

  function makeDecoder(cfg) {
    const myGen = gen;
    const d = new VideoDecoder({
      output(vf) {
        const t = vf.timestamp / 1000;
        if (myGen !== gen || t < drawFromT) { vf.close(); return; }
        if (t > outT) outT = t;
        held.push({ t, vf });
        if (held.length > heldMax) { try { held.shift().vf.close(); } catch (_) {} } // GPU 메모리 보호
        present();
      },
      error(e) {
        if (myGen !== gen) return;
        dec = null; fed = null;
        errors++;
        if (errors >= 3 && onFatal) onFatal(e);
      },
    });
    d.configure(cfg);
    return d;
  }

  function restart(cfg) {
    gen++;
    if (dec) { try { dec.close(); } catch (_) {} }
    closeHeld();
    dec = makeDecoder(cfg);
    decCfg = cfg;
    outT = -Infinity;
  }

  function feed(from, to) {
    for (let i = from; i <= to; i++) {
      const b = store.at(i).blob;
      try {
        dec.decode(new EncodedVideoChunk({ type: b.type, timestamp: b.ts, data: b.data }));
      } catch (_) { fed = null; return; }
      if (!fed) fed = { firstT: store.at(i).t, lastT: store.at(i).t };
      else fed.lastT = store.at(i).t;
    }
  }

  function show(frame, opts = {}) {
    const mirror = !!opts.mirror;
    if (!frame || !store) {
      wantT = null;
      if (shownT !== null) { gen++; if (dec) { try { dec.close(); } catch (_) {} dec = null; } fed = null; closeHeld(); clear(); }
      return;
    }
    wantT = frame.t; wantMirror = mirror;
    if (frame.t === shownT && mirror === shownMirror) return;
    if (held.some((h) => h.t === frame.t)) { present(); return; }
    const idx = store.find(frame.t);
    if (idx < 0) return;
    // 이미 해독돼 지나간 프레임(뒤로 한 장 등)은 다시 해독해야 한다
    const live = dec && dec.state === 'configured' && frame.t > outT;
    let plan = planFeed(store, { idx, ahead: opts.ahead || 0, fed: live ? fed : null, maxSkip });
    if (!plan) { present(); return; }
    if (!plan.reset && store.at(plan.from).blob.cfg !== decCfg) plan = planFeed(store, { idx, ahead: opts.ahead || 0, fed: null, maxSkip });
    if (!plan) return;
    if (plan.reset || !dec || dec.state !== 'configured' || store.at(plan.from).blob.cfg !== decCfg) {
      restart(store.at(plan.from).blob.cfg);
      fed = null;
      drawFromT = plan.drawFromT === null ? -Infinity : plan.drawFromT;
    }
    feed(plan.from, plan.to);
  }

  return {
    show,
    // 단계(60·120)에 맞춘 키프레임 간격·보관 한도. 둘 다 시각으로는 60과 같은 크기(0.5초·약 0.2초)
    configure({ gop = GOP, held = H264_DEFAULTS.heldMax } = {}) { maxSkip = gop * 2; heldMax = held; },
    resetErrors() { errors = 0; },
    get decodeQueueSize() { return dec ? dec.decodeQueueSize : 0; },
    setSource(s) { store = s; gen++; if (dec) { try { dec.close(); } catch (_) {} dec = null; } fed = null; closeHeld(); },
    get shownT() { return shownT; },
    get drawMs() { return drawMs; },
    get drawCount() { return drawN; },
    get heldCount() { return held.length; },
    reset() { gen++; if (dec) { try { dec.close(); } catch (_) {} dec = null; } fed = null; wantT = null; closeHeld(); clear(); },
  };
}
