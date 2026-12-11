// 저장 fps 단계(30 JPEG / 60 H.264 / 120 H.264)를 정하는 순수 로직.

// 60fps(H.264) 방식을 쓸지 정한다. 하나라도 모자라면 지금의 30fps JPEG 방식.
// want: 60 이상을 켜 둠, capsMax: 카메라 최대 fps(getCapabilities), actual: 실제 받은 fps(getSettings),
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

// 주소 ?fps= 와 저장값(fm.fps60)으로 상한을 정한다. 옛 저장값 '0'(30으로 끔)·'1'(켬=기본)과 호환.
// 반환 save: 저장할 값(없으면 null). '1'·없음 = 기본(자동, 최대 120), '60' = 60 상한, '0' = 30 상한.
export function readFpsCap(q, stored) {
  if (q === '120') return { cap: 120, save: '1' };
  if (q === '60') return { cap: 60, save: '60' };
  if (q === '30') return { cap: 30, save: '0' };
  if (stored === '0') return { cap: 30, save: null };
  if (stored === '60') return { cap: 60, save: null };
  return { cap: 120, save: null };
}

// 단계별 상수. 60 값은 iPad 실측 합격(59.3fps)한 그대로 둔다.
// gop: 키프레임 간격(0.5초), maxSkip: 이어서 넣을 최대 장수(1초), busyQ: 압축 대기 이 장수 넘으면 건너뜀(약 33ms),
// ahead: 해독 미리 넣기(약 25~50ms), heldMax: 해독됐지만 아직 안 보인 프레임 최대(GPU 메모리 보호), guardMin: 저속 감시 기준
const PARAMS = {
  30: { intervalMs: 33, tolMs: 20 },
  60: { intervalMs: 1000 / 60, tolMs: 8, gop: 30, bitrate: 5_000_000, busyQ: 2, ahead: 3, heldMax: 12, guardMin: 50 },
  // 120: 박자 8.3ms라 흔들림 여유 4ms. 장당 비트는 60보다 적게(장 사이 움직임이 반이라 P조각이 작음): 8Mbps
  120: { intervalMs: 1000 / 120, tolMs: 4, gop: 60, bitrate: 8_000_000, busyQ: 4, ahead: 6, heldMax: 20, guardMin: 100 },
};
export function fpsParams(mode) {
  const p = PARAMS[mode] || PARAMS[30];
  return p.gop ? { ...p, maxSkip: p.gop * 2 } : { ...p };
}

// 레벨 4.2(720p 약 145fps까지). 4.0은 720p 약 68fps까지라 120엔 안 된다. 순서: 기본(constrained baseline), 메인, 하이
export const CODECS_120 = ['avc1.42E02A', 'avc1.4D402A', 'avc1.64002A'];
const CAM_120_MIN = 115;   // 카메라 최대가 이 이상이면 120급(119.88 등 근접값 포함)
const ACTUAL_120_MIN = 100;
const MAX_PIXELS_120 = 1280 * 720;

// 120을 시도해 볼지(카메라를 올려 보기 전). 60 판정이 통과한 기기만.
// rVFC는 화면 갱신 박자에 묶여 60Hz 화면이면 카메라 120장을 다 못 받는다 → 카메라 프레임을 직접 읽는
// MediaStreamTrackProcessor가 있으면 그 길(processor), 없으면 화면이 100Hz 이상일 때만 rVFC.
// fell: 이번 실행에서 120 → 60으로 낮췄음, saved: 이 기기·이 버전에서 낮춘 기억(fell120Saved가 돌려준 이유)
export function pre120({ cap, mode60, capsMax, width, height, screenHz, hasProcessor, fell = false, saved = false }) {
  const no = (why) => ({ go: false, why, source: '' });
  if (!(cap >= 120)) return no('cap');
  if (mode60 !== 60) return no('base');
  if (fell) return no('fell');
  if (saved) return no(typeof saved === 'string' ? saved : 'fell_saved');
  if (!(capsMax >= CAM_120_MIN)) return no('cam_max');
  if (!(width * height <= MAX_PIXELS_120)) return no('size');
  if (hasProcessor) return { go: true, why: 'ok', source: 'processor' };
  if (screenHz >= 100) return { go: true, why: 'ok', source: 'rvfc' };
  return no('screen_hz');
}

// applyConstraints로 120을 요청한 뒤 getSettings 비교. 해상도가 바뀌면(일부 안드로이드는 120을 저해상도에서만 줌)
// 또는 실제 fps가 100 미만이면 60으로 되돌린다.
export function judge120Camera({ before, after }) {
  if (!after || !(after.frameRate >= ACTUAL_120_MIN)) return { ok: false, why: 'cam_actual' };
  if (!before || after.width !== before.width || after.height !== before.height) return { ok: false, why: 'cam_size' };
  return { ok: true, why: 'ok' };
}

// 카메라를 120으로 올린 뒤, 링에 쌓기 전에 실제 받은 장수로 잰다(getSettings는 120이라 알리고 80만 주는 카메라가 있음)
export function measured120({ frames, ms }) {
  const fps = ms > 0 ? (frames * 1000) / ms : 0;
  return { ok: fps >= ACTUAL_120_MIN, fps };
}

// 120 → 60으로 낮춘 기억. 저장값 = 그때의 release, 사전 측정에서 떨어졌으면 뒤에 '|measured'.
// 같은 버전일 때만 유효해 다음 버전에서 다시 시도한다. 읽으면 why120 이유('fell_saved'·'measured_saved'·'')
export function fell120Value(release, why) {
  return why === 'cam_measured' ? release + '|measured' : release;
}
export function fell120Saved(stored, release) {
  if (!stored) return '';
  if (stored === release) return 'fell_saved';
  if (stored === release + '|measured') return 'measured_saved';
  return '';
}

// 이번 실행에서 한 단계 낮추기(120 → 60 → 30)
export function stepDown(mode) {
  return mode >= 120 ? 60 : 30;
}

// 비트레이트(bps)로 seconds 동안 쌓이는 바이트
export function bufferBytes(bitrate, seconds) {
  return (bitrate / 8) * seconds;
}

// 120을 못 해 60 요청으로 되돌린 뒤, 60 방식을 그대로 써도 되는지(올리기 전과 같은 크기·50fps 이상)
export function restoredOk({ before, restored }) {
  return !!(restored && before && restored.frameRate >= 50 && restored.width === before.width && restored.height === before.height);
}
