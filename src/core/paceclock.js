// 캡처 박자를 잴 시계 고르기 + 카메라 알림 기록.
// 카메라 시각(mediaTime)이 실제로 흐르면 그 시각으로 박자를 잰다(화면 시각으로 재면 정상 프레임을 버림, PC 807장 중 644장).
// iPad Safari처럼 mediaTime이 0 등에 고정되면 화면 시각을 쓴다(fm-v14는 고정된 시각을 써서 첫 장 뒤 전부 버리고 멈춤 반복).
// 판정은 첫 JUDGE_N번 알림 동안 화면 시각으로 쌓으면서 하고, 카메라 시각 모드에서도 STUCK_N번 연속 안 흐르면 화면 시각으로 돌아간다.
const JUDGE_N = 6;
const STUCK_N = 3;

export function createPaceClock() {
  let mode = 'judge';      // judge → media | screen
  let n = 0, flows = 0, stuck = 0, lastMT = null;
  let times = [];
  let lastNow = null;
  let s = fresh();
  function fresh() { return { calls: 0, gapMax: 0, fpsMin: Infinity }; }

  return {
    // nowMs: 알림의 화면 시각, mediaTimeSec: 카메라 시각(없을 수 있음). 박자를 잴 ms 시각을 돌려준다.
    tick(nowMs, mediaTimeSec) {
      s.calls++;
      if (lastNow !== null && nowMs > lastNow) { const g = nowMs - lastNow; if (g > s.gapMax) s.gapMax = g; }
      if (lastNow !== null && nowMs < lastNow) times = [];
      lastNow = nowMs;
      times.push(nowMs);
      while (times.length && times[0] < nowMs - 1000) times.shift();
      const span = times[times.length - 1] - times[0];
      if (times.length > 1 && span >= 900) { const f = ((times.length - 1) * 1000) / span; if (f < s.fpsMin) s.fpsMin = f; }

      const mt = typeof mediaTimeSec === 'number' && Number.isFinite(mediaTimeSec) ? mediaTimeSec * 1000 : null;
      const moved = mt !== null && lastMT !== null && mt !== lastMT;
      if (mt !== null) lastMT = mt;
      if (mode === 'judge') {
        n++;
        if (moved && mt > 0) flows++;
        if (n >= JUDGE_N) mode = flows >= JUDGE_N - 2 ? 'media' : 'screen';
        return nowMs;
      }
      if (mode === 'media') {
        if (moved) { stuck = 0; return mt; }
        if (++stuck >= STUCK_N) { mode = 'screen'; return nowMs; }
        return mt === null ? nowMs : mt;
      }
      return nowMs;
    },
    get mode() { return mode; },
    take() { const r = { ...s, fpsMin: s.fpsMin === Infinity ? 0 : s.fpsMin, mode }; s = fresh(); return r; },
    reset() { mode = 'judge'; n = 0; flows = 0; stuck = 0; lastMT = null; times = []; lastNow = null; s = fresh(); },
  };
}
