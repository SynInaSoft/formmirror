// 시간 기준 프레임 링버퍼. 프레임 = { t: ms, blob: { size } }
export class FrameRing {
  constructor({ keepMs = 65000 } = {}) {
    this.keepMs = keepMs;
    this.clear();
  }

  clear() {
    this._a = [];
    this._start = 0;
    this._bytes = 0;
  }

  get length() { return this._a.length - this._start; }
  get bytes() { return this._bytes; }
  get oldestT() { return this.length ? this._a[this._start].t : null; }
  get newestT() { return this.length ? this._a[this._a.length - 1].t : null; }

  push(t, blob) {
    const last = this.newestT;
    if (last !== null && t <= last) return;
    this._a.push({ t, blob });
    this._bytes += blob.size || 0;
  }

  prune(now) {
    const cut = now - this.keepMs;
    while (this._start < this._a.length && this._a[this._start].t < cut) {
      this._bytes -= this._a[this._start].blob.size || 0;
      this._a[this._start] = null;
      this._start++;
    }
    if (this._start > 64 && this._start * 2 > this._a.length) {
      this._a = this._a.slice(this._start);
      this._start = 0;
    }
  }

  // t 이하에서 가장 최근 프레임의 배열 인덱스, 없으면 -1
  _indexAt(t) {
    let lo = this._start, hi = this._a.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this._a[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  frameAt(t) {
    const i = this._indexAt(t);
    return i < 0 ? null : this._a[i];
  }

  fillRatio(now, delayMs) {
    if (!this.length || delayMs <= 0) return this.length ? 1 : 0;
    return Math.max(0, Math.min(1, (now - this.oldestT) / delayMs));
  }

  snapshot(from, to) {
    const out = [];
    for (let i = this._start; i < this._a.length; i++) {
      const f = this._a[i];
      if (f.t >= from && f.t <= to) out.push(f);
    }
    return out;
  }
}
