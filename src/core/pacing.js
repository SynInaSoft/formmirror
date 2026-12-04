// 캡처 박자: 카메라 프레임마다 불려 "이번 프레임을 쌓을지" 정한다.
// 박자보다 20ms까지 이르게 온 프레임은 받는다(흔들림 여유). 평균은 due가 지킨다.
const TOL_MS = 20; // 30fps 기본. 60fps는 박자(16.7ms)보다 작아야 해서 createPacer의 tolMs로 따로 준다
const WINDOW_MS = 2000;

export function createPacer({ minIntervalMs = 33, tolMs = TOL_MS } = {}) {
  let due = null;
  let captured = 0;
  let skippedBusy = 0;
  let done = [];          // 최근 2초 완료 시각
  let recent = [];        // 최근 2초 [완료 시각, 압축 ms]
  let encSum = 0, encN = 0;

  return {
    // 적립식 박자(12-01): "직전 장과 25ms 넘게 떨어졌나" 대신 목표 박자(due)를 따라간다.
    // 한 박자 늦게 온 프레임 몫은 다음 프레임에서 채우고(최대 2박자 묶음), 카메라가 더 빨라도 평균 목표 fps를 넘지 않는다.
    // iPad는 화면 시각밖에 없어 프레임이 화면 갱신(16.7ms)에 붙어 들어오는데, 예전 방식은 그 정상 프레임을 버렸다(모의 300 중 200).
    // 시각이 되돌아가거나(시계 전환·카메라 재시작) 2박자 넘게 비면 새로 시작한다. 버리는 쪽으로 계속 막히는 경로는 없다.
    shouldCapture(t, busy) {
      if (due === null || t < due - minIntervalMs || t - due > 2 * minIntervalMs) due = t - minIntervalMs;
      if (t < due + minIntervalMs - tolMs) return false;
      if (busy) { skippedBusy++; return false; }
      due = Math.max(due + minIntervalMs, t - minIntervalMs);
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
    reset() { due = null; captured = 0; skippedBusy = 0; done = []; recent = []; encSum = 0; encN = 0; },
  };
}
