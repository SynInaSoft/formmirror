// 되돌려보기 상태: 고정된 프레임 배열 위에서 찾기·재생·한 장씩.
const RATES = [0.25, 0.5, 1];

function indexAtOrBefore(frames, t) {
  let lo = 0, hi = frames.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function createReview(frames, { pressT, delayMs }) {
  const n = frames.length;
  let index = n ? indexAtOrBefore(frames, pressT - delayMs) : 0;
  let playing = false;
  let rate = 1;
  let vt = n ? frames[index].t : 0; // 재생 가상 시각

  const setIndex = (i) => { index = Math.max(0, Math.min(n - 1, i)); vt = n ? frames[index].t : 0; };

  return {
    get index() { return index; },
    get playing() { return playing; },
    get rate() { return rate; },
    get length() { return n; },
    current() { return n ? frames[index] : null; },
    offsetSec() { return n ? (frames[index].t - pressT) / 1000 : 0; },
    ratio() { return n > 1 ? index / (n - 1) : 0; },
    seekRatio(r) { if (!n) return; setIndex(Math.round(Math.max(0, Math.min(1, r)) * (n - 1))); },
    step(d) { if (!n) return; playing = false; setIndex(index + (d > 0 ? 1 : -1)); },
    toggle() {
      if (!n) return;
      if (!playing && index >= n - 1) setIndex(0);
      playing = !playing;
    },
    setRate(r) { if (RATES.includes(r)) rate = r; },
    tick(dtMs) {
      if (!playing || !n) return;
      vt += dtMs * rate;
      const last = frames[n - 1].t;
      if (vt >= last) { index = n - 1; vt = last; playing = false; return; }
      index = indexAtOrBefore(frames, vt + 0.001);
    },
  };
}
