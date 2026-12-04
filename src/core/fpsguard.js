// 60 방식에서 저장 fps가 오래 낮으면(카메라가 60이라 해 놓고 덜 주는 폰, 열로 느려진 기기) 30으로 돌아가라고 알린다.
// 시작 직후 warmupMs 동안은 보지 않고, minFps 아래가 holdMs 넘게 이어질 때만 true(한 번 떨어졌다 회복하면 처음부터).
export function createLowFpsGuard({ minFps = 50, holdMs = 10000, warmupMs = 5000 } = {}) {
  let startAt = null, lowSince = null;
  return {
    start(now) { startAt = now; lowSince = null; },
    check(now, fps) {
      if (startAt === null || now - startAt < warmupMs) return false;
      if (fps >= minFps) { lowSince = null; return false; }
      if (lowSince === null) lowSince = now;
      return now - lowSince >= holdMs;
    },
  };
}
