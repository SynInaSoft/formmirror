// H.264 조각 저장소에서 "무엇을 해독기에 넣을지" 정하는 순수 로직.
// 저장소(store) = { start, end(미포함), at(i) → { t, blob: { key } }, find(t) → 같은 t의 인덱스 또는 -1 }
// 링버퍼는 앞이 지워지며 인덱스가 바뀌므로, 지난번 넣은 위치는 시각(t)으로 기억하고 매번 인덱스로 바꾼다.

export function keyAtOrBefore(store, i) {
  for (let k = Math.min(i, store.end - 1); k >= store.start; k--) if (store.at(k).blob.key) return k;
  return -1;
}

export function keyAfter(store, i) {
  for (let k = Math.max(i, store.start); k < store.end; k++) if (store.at(k).blob.key) return k;
  return -1;
}

// idx: 보여 줄 조각, ahead: 미리 넣을 장수(해독 지연 숨김), fed: { lastT, firstT } 지난번 넣은 범위(없으면 null)
// 반환: null(넣을 것 없음·이미 해독 중) 또는 { reset, from, to, drawFromT }
export function planFeed(store, { idx, ahead = 0, fed, maxSkip }) {
  if (idx < store.start || idx >= store.end) return null;
  const to = Math.min(store.end - 1, idx + ahead);
  if (fed) {
    const lastIdx = store.find(fed.lastT);
    const firstIdx = store.find(fed.firstT);
    if (lastIdx >= 0) {
      // 이미 넣은 범위 안이면 기다린다(해독 결과가 곧 나옴)
      if (idx <= lastIdx && firstIdx >= 0 && idx >= firstIdx) {
        return to > lastIdx ? { reset: false, from: lastIdx + 1, to, drawFromT: null } : null;
      }
      // 조금 앞이면 이어서 넣는다
      if (idx > lastIdx && idx - lastIdx <= maxSkip) return { reset: false, from: lastIdx + 1, to, drawFromT: null };
    }
  }
  // 처음·뒤로 가기·너무 멀리 건너뜀: 그 앞 키프레임부터 다시
  let k = keyAtOrBefore(store, idx);
  let drawFromT = store.at(idx).t;
  if (k < 0) {
    k = keyAfter(store, idx); // 링 맨 앞이 키프레임 없이 잘린 경우: 다음 키프레임부터
    if (k < 0) return null;
    drawFromT = store.at(k).t;
  }
  return { reset: true, from: k, to: Math.max(to, k), drawFromT };
}

// 배열을 저장소 모양으로(되돌려보기용). 프레임 시각은 오름차순.
export function arrayStore(frames) {
  return {
    start: 0,
    get end() { return frames.length; },
    at: (i) => frames[i],
    find(t) {
      let lo = 0, hi = frames.length - 1;
      while (lo <= hi) { const m = (lo + hi) >> 1; const v = frames[m].t; if (v === t) return m; if (v < t) lo = m + 1; else hi = m - 1; }
      return -1;
    },
  };
}
