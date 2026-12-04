// 층(시트·되돌려보기·잠금)과 브라우저 뒤로 가기를 한 줄로 맞춘다.
// history.back()은 나중에 popstate를 내므로, 그 사이에 새 항목을 push하면 순서가 꼬인다.
// 그래서 뒤로 가기가 끝나기 전의 push는 미뤘다가 popstate를 받은 뒤 실행한다.
export function createLayers(hist) {
  const layers = [];
  const queued = [];
  let pendingBacks = 0;

  function rawPush(state) { try { hist.pushState(state, ''); } catch (_) { /* 기록 못 해도 층은 동작 */ } }
  function flush() { if (pendingBacks === 0) while (queued.length) rawPush(queued.shift()); }
  function pushState(state) { if (pendingBacks > 0) queued.push(state); else rawPush(state); }
  function back() {
    if (queued.length) { queued.pop(); return; } // 아직 쌓지 않은 항목이면 쌓지 않는 것으로 끝
    pendingBacks++;
    try { hist.back(); } catch (_) { pendingBacks--; flush(); }
  }

  return {
    get size() { return layers.length; },
    top() { return layers[layers.length - 1] || null; },
    has(name) { return layers.some((l) => l.name === name); },
    pushState,
    back,
    open(name, closeFn) { layers.push({ name, closeFn }); pushState({ fm: name }); },
    close() {
      const top = layers.pop();
      if (!top) return false;
      top.closeFn();
      back();
      return true;
    },
    // popstate마다 부른다. 'ignored'(우리가 부른 back), 'closed'(사용자 뒤로 가기로 맨 위 층 닫음), 'none'
    onPop() {
      if (pendingBacks > 0) { pendingBacks--; flush(); return 'ignored'; }
      const top = layers.pop();
      if (top) { top.closeFn(); return 'closed'; }
      return 'none';
    },
    // 잠금 중 사용자 뒤로 가기는 층을 닫지 않고 되돌려 쌓는다
    isPendingBack() { return pendingBacks > 0; },
  };
}
