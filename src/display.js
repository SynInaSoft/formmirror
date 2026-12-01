// 프레임(JPEG Blob)을 표시 캔버스에 그린다. 같은 프레임이면 다시 그리지 않는다.
// reset()은 캔버스를 지우고, 그 전에 시작된 해독 결과는 버린다(세대 번호).
export function createDisplay(canvas) {
  const ctx = canvas.getContext('2d');
  let shownT = null, shownMirror = null;
  let decoding = false, pending = null, gen = 0;
  let drawMs = 0, drawN = 0; // 화면 그리기(해독+그리기) 평균 ms, 속도 기록용

  function clear() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shownT = null;
  }

  async function draw(frame, mirror) {
    const myGen = gen;
    decoding = true;
    const t0 = performance.now();
    try {
      const bmp = await createImageBitmap(frame.blob);
      if (myGen === gen) {
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
          canvas.width = bmp.width; canvas.height = bmp.height;
        }
        ctx.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? bmp.width : 0, 0);
        ctx.drawImage(bmp, 0, 0);
        shownT = frame.t; shownMirror = mirror;
        const ms = performance.now() - t0;
        drawMs = drawN ? drawMs * 0.9 + ms * 0.1 : ms; drawN++;
      }
      if (bmp.close) bmp.close();
    } catch (_) {
      // 깨진 프레임은 건너뛴다
    } finally {
      decoding = false;
    }
    if (pending) { const p = pending; pending = null; await show(p.frame, p.opts); }
  }

  async function show(frame, opts = {}) {
    const mirror = !!opts.mirror;
    if (!frame) {
      pending = null;
      if (shownT !== null) { gen++; clear(); }
      return;
    }
    if (frame.t === shownT && mirror === shownMirror) return;
    if (decoding) { pending = { frame, opts }; return; }
    await draw(frame, mirror);
  }

  return {
    show,
    get shownT() { return shownT; },
    get drawMs() { return drawMs; },
    get drawCount() { return drawN; },
    reset() { gen++; pending = null; clear(); },
  };
}
