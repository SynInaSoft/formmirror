// 카메라가 실제로 내보낸 프레임 박자 재기(requestVideoFrameCallback의 mediaTime·presentedFrames).
// 캡처 fps가 떨어질 때 "카메라가 덜 보냈나(cam_fps_min·cam_gap_max)" vs "화면이 프레임을 건너뛰었나(rvfc_miss)"를 가른다.
export function createCamMeter() {
  let lastMT = null, lastPF = null;
  let times = [];
  let s = fresh();
  function fresh() { return { gapMax: 0, fpsMin: Infinity, miss: 0, frames: 0 }; }
  return {
    frame(mediaTimeSec, presentedFrames) {
      if (typeof mediaTimeSec !== 'number' || !Number.isFinite(mediaTimeSec)) return;
      const mt = mediaTimeSec * 1000;
      s.frames++;
      if (lastMT !== null && mt > lastMT) { const g = mt - lastMT; if (g > s.gapMax) s.gapMax = g; }
      if (lastMT !== null && mt < lastMT) times = []; // 카메라 다시 시작
      lastMT = mt;
      if (typeof presentedFrames === 'number') {
        if (lastPF !== null && presentedFrames - lastPF > 1) s.miss += presentedFrames - lastPF - 1;
        lastPF = presentedFrames;
      }
      times.push(mt);
      while (times.length && times[0] < mt - 1000) times.shift();
      const span = times[times.length - 1] - times[0];
      if (times.length > 1 && span >= 900) {
        const f = ((times.length - 1) * 1000) / span;
        if (f < s.fpsMin) s.fpsMin = f;
      }
    },
    take() { const r = { ...s, fpsMin: s.fpsMin === Infinity ? 0 : s.fpsMin }; s = fresh(); return r; },
    reset() { lastMT = null; lastPF = null; times = []; s = fresh(); },
  };
}
