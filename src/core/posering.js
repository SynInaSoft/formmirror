// 자세 결과(관절 좌표) 저장소. 영상 프레임과 따로, 계산한 시각으로 쌓는다(초당 약 10번).
// 화면은 몇 초 늦은 프레임을 보여 주므로, 그 프레임 시각 앞뒤 결과를 이어(보간) 그린다.
// lm = Float32Array [x0, y0, x1, y1, ...] (0~1 비율 좌표), 없으면 null(사람 못 찾음)
export const MAX_GAP_MS = 300; // 앞뒤 결과가 이보다 멀면 잇지 않고 가까운 쪽만(그것도 이 안일 때만)

function idxAtOrBefore(a, t) {
  let lo = 0, hi = a.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

export function poseAt(a, t) {
  const i = idxAtOrBefore(a, t);
  const p = i >= 0 ? a[i] : null, n = i + 1 < a.length ? a[i + 1] : null;
  if (p && n && p.lm && n.lm && n.t - p.t <= MAX_GAP_MS) {
    const k = n.t === p.t ? 0 : (t - p.t) / (n.t - p.t);
    const out = new Float32Array(p.lm.length);
    for (let j = 0; j < out.length; j++) out[j] = p.lm[j] + (n.lm[j] - p.lm[j]) * k;
    return out;
  }
  const near = [p, n].filter((x) => x && x.lm && Math.abs(x.t - t) <= MAX_GAP_MS / 2).sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
  return near ? near.lm : null;
}

export class PoseRing {
  constructor({ keepMs = 65000 } = {}) { this.keepMs = keepMs; this.clear(); }
  clear() { this.a = []; }
  get length() { return this.a.length; }
  push(t, lm) {
    const last = this.a.length ? this.a[this.a.length - 1].t : -Infinity;
    if (t <= last) return;
    this.a.push({ t, lm });
    let k = 0;
    while (k < this.a.length && this.a[k].t < t - this.keepMs) k++;
    if (k > 32) this.a = this.a.slice(k); // 조금씩 모아 한 번에 잘라 냄
  }
  at(t) { return poseAt(this.a, t); }
  snapshot(from, to) { return this.a.filter((x) => x.t >= from - MAX_GAP_MS && x.t <= to + MAX_GAP_MS); }
}
