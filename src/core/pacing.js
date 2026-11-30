// 캡처 박자: 카메라 프레임마다 불려 "이번 프레임을 쌓을지" 정한다.
// 30fps 카메라의 박자 흔들림(29~35ms)에 프레임을 놓치지 않도록 8ms 여유를 둔다.
const SLACK_MS = 8;
const WINDOW_MS = 2000;

export function createPacer({ minIntervalMs = 33 } = {}) {
  let last = -Infinity;
  let captured = 0;
  let skippedBusy = 0;
  let done = [];          // 최근 2초 완료 시각
  let encSum = 0, encN = 0;

  return {
    shouldCapture(t, busy) {
      if (t - last < minIntervalMs - SLACK_MS) return false;
      if (busy) { skippedBusy++; return false; }
      last = t;
      captured++;
      return true;
    },
    markDone(t, encodeMs) {
      done.push(t);
      encSum += encodeMs; encN++;
    },
    stats(now = done.length ? done[done.length - 1] : 0) {
      done = done.filter((x) => x > now - WINDOW_MS);
      const fps = done.length > 1 ? ((done.length - 1) * 1000) / (done[done.length - 1] - done[0]) : 0;
      return { captured, skippedBusy, fps, encodeMs: encN ? encSum / encN : 0 };
    },
    reset() { last = -Infinity; captured = 0; skippedBusy = 0; done = []; encSum = 0; encN = 0; },
  };
}
