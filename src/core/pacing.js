// 캡처 박자: 카메라 프레임마다 불려 "이번 프레임을 쌓을지" 정한다.
// 30fps 카메라의 박자 흔들림(29~35ms)에 프레임을 놓치지 않도록 8ms 여유를 둔다.
const SLACK_MS = 8;
const WINDOW_MS = 2000;

export function createPacer({ minIntervalMs = 33 } = {}) {
  let last = -Infinity;
  let captured = 0;
  let skippedBusy = 0;
  let done = [];          // 최근 2초 완료 시각
  let recent = [];        // 최근 2초 [완료 시각, 압축 ms]
  let encSum = 0, encN = 0;

  return {
    // t는 카메라 프레임 시각(mediaTime ms)이 좋다. 화면 갱신 시각으로 재면 두 프레임이 이웃한 화면 박자(16.7ms)에
    // 걸릴 때 정상 프레임을 버린다(12-01 PC 모의: 카메라 30장 중 24장만 쌓임). 카메라가 다시 켜져 시각이 되돌아가면 새로 센다.
    shouldCapture(t, busy) {
      if (t < last) last = -Infinity;
      if (t - last < minIntervalMs - SLACK_MS) return false;
      if (busy) { skippedBusy++; return false; }
      last = t;
      captured++;
      return true;
    },
    markDone(t, encodeMs) {
      done.push(t);
      encSum += encodeMs; encN++;
      recent.push([t, encodeMs]);
    },
    stats(now = done.length ? done[done.length - 1] : 0) {
      done = done.filter((x) => x > now - WINDOW_MS);
      recent = recent.filter((x) => x[0] > now - WINDOW_MS);
      let rSum = 0, rMax = 0;
      for (const [, ms] of recent) { rSum += ms; if (ms > rMax) rMax = ms; }
      const fps = done.length > 1 ? ((done.length - 1) * 1000) / (done[done.length - 1] - done[0]) : 0;
      return { captured, skippedBusy, fps, encodeMs: encN ? encSum / encN : 0, encRecentMs: recent.length ? rSum / recent.length : 0, encMaxMs: rMax };
    },
    reset() { last = -Infinity; captured = 0; skippedBusy = 0; done = []; recent = []; encSum = 0; encN = 0; },
  };
}
