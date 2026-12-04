// 60fps(H.264) 방식을 쓸지 정한다. 하나라도 모자라면 지금의 30fps JPEG 방식.
// want: 60을 켜 둠(주소 ?fps=60 등), capsMax: 카메라 최대 fps(getCapabilities), actual: 실제 받은 fps(getSettings),
// enc/dec: 이 크기·60fps H.264 압축·해독 지원
export function chooseFpsMode({ want, capsMax, actual, enc, dec }) {
  if (!want) return { mode: 30, why: 'off' };
  if (!(capsMax >= 60)) return { mode: 30, why: 'cam_max' };
  if (!(actual >= 50)) return { mode: 30, why: 'cam_actual' };
  if (!enc) return { mode: 30, why: 'encoder' };
  if (!dec) return { mode: 30, why: 'decoder' };
  return { mode: 60, why: 'ok' };
}

// 60 방식에서 해독 오류가 거듭되면 30으로 돌아간다
export function createFailCounter(limit = 3) {
  let n = 0;
  return { hit() { n++; return n >= limit; }, get count() { return n; }, reset() { n = 0; } };
}
