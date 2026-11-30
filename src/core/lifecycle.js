// 앱이 가려졌다 다시 보이면 쌓인 프레임을 비우고 카메라를 다시 시작한다.
export function createLifecycle({ ring, onRestart }) {
  let wasHidden = false;
  return {
    handleVisibility(hidden) {
      if (hidden) { wasHidden = true; return; }
      if (wasHidden) {
        wasHidden = false;
        ring.clear();
        onRestart();
      }
    },
  };
}
