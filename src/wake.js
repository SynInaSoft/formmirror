// 화면 꺼짐 방지. Wake Lock이 되면 'lock', 안 되면 소리 없는 작은 영상 반복으로 'video', 둘 다 안 되면 'none'.
let lock = null;
let video = null;

function makeKeepVideo() {
  const c = document.createElement('canvas');
  c.width = 2; c.height = 2;
  const g = c.getContext('2d');
  let on = false;
  setInterval(() => { on = !on; g.fillStyle = on ? '#010101' : '#000'; g.fillRect(0, 0, 2, 2); }, 1000);
  const v = document.createElement('video');
  v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute('playsinline', '');
  v.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;';
  v.srcObject = c.captureStream ? c.captureStream(1) : null;
  document.body.appendChild(v);
  return v;
}

export async function keepAwake() {
  if ('wakeLock' in navigator) {
    try {
      if (lock && !lock.released) return 'lock';
      lock = await navigator.wakeLock.request('screen');
      return 'lock';
    } catch (_) { /* 홈 화면 모드 등에서 막히면 아래로 */ }
  }
  try {
    if (!video) video = makeKeepVideo();
    if (!video.srcObject) return 'none';
    await video.play();
    return 'video';
  } catch (_) {
    return 'none';
  }
}
