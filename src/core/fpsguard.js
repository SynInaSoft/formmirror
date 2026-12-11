// 60 방식에서 저장 fps가 오래 낮으면(카메라가 60이라 해 놓고 덜 주는 폰, 열로 느려진 기기) 30으로 돌아가라고 알린다.
// 시작 직후 warmupMs 동안은 보지 않고, minFps 아래가 holdMs 넘게 이어질 때만 true(한 번 떨어졌다 회복하면 처음부터).
// 120 방식은 같은 감시를 minFps 100으로 써서 60으로 내린다(fpsmode.js fpsParams.guardMin).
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

// 나쁜 상태(bad)가 holdMs 넘게 이어질 때만 true. 120 방식에서 해독이 못 따라가 화면이 뒤처지는지 볼 때 쓴다.
export function createHoldGuard({ holdMs = 10000, warmupMs = 5000 } = {}) {
  let startAt = null, badSince = null;
  return {
    start(now) { startAt = now; badSince = null; },
    check(now, bad) {
      if (startAt === null || now - startAt < warmupMs) return false;
      if (!bad) { badSince = null; return false; }
      if (badSince === null) badSince = now;
      return now - badSince >= holdMs;
    },
  };
}
