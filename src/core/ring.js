// 시간 기준 프레임 링버퍼. 프레임 = { t: ms, blob: { size } }
export class FrameRing {
  // keyAligned: H.264 조각처럼 키프레임부터만 풀 수 있는 경우, 앞을 지울 때 다음 키프레임 앞까지 함께 지워 맨 앞을 키프레임으로 둔다
  constructor({ keepMs = 65000, keyAligned = false } = {}) {
    this.keepMs = keepMs;
    this.keyAligned = keyAligned;
    this.clear();
  }

  clear() {
    this._a = [];
    this._start = 0;
    this._bytes = 0;
    this._trimCut = -Infinity;
    this._toKey = false;
    this._stats = { maxDrop: 0, maxMs: 0, dropped: 0 };
  }

  // 이 시각보다 오래된 프레임을 지우기로 예약한다. 실제 삭제는 prune이 몇 장씩 나눠 한다.
  trimBefore(t) { if (t > this._trimCut) this._trimCut = t; }

  // 지난 호출 이후 정리 통계(한 번에 지운 최대 장수·최대 ms·총 장수)를 돌려주고 비운다.
  takeStats() { const s = this._stats; this._stats = { maxDrop: 0, maxMs: 0, dropped: 0 }; return s; }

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

  // maxDrop: 한 번에 지울 최대 장수. 한꺼번에 많이 지우면 해제가 몰려 화면이 끊길 수 있어 나눠 지운다.
  prune(now, maxDrop = Infinity) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const cut = Math.max(now - this.keepMs, this._trimCut);
    let n = 0;
    while (n < maxDrop && this._start < this._a.length) {
      const head = this._a[this._start];
      if (head.t < cut) this._toKey = this.keyAligned;
      else if (!(this._toKey && !head.blob.key && this._start < this._a.length - 1)) { this._toKey = false; break; }
      this._bytes -= head.blob.size || 0;
      this._a[this._start] = null;
      this._start++;
      n++;
    }
    if (this._start > 64 && this._start * 2 > this._a.length) {
      this._a = this._a.slice(this._start);
      this._start = 0;
    }
    if (n) {
      const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
      const st = this._stats;
      st.dropped += n;
      if (n > st.maxDrop) st.maxDrop = n;
      if (ms > st.maxMs) st.maxMs = ms;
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

  // 저장소 모양(gop.js): 배열 인덱스 그대로. 앞이 지워지면 인덱스가 바뀌니 시각(t)으로 다시 찾는다.
  get start() { return this._start; }
  get end() { return this._a.length; }
  at(i) { return this._a[i]; }
  find(t) { const i = this._indexAt(t); return i >= 0 && this._a[i].t === t ? i : -1; }

  snapshot(from, to) {
    const out = [];
    for (let i = this._start; i < this._a.length; i++) {
      const f = this._a[i];
      if (f.t >= from && f.t <= to) out.push(f);
    }
    return out;
  }
}
