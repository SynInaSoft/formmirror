// 화면 갱신(requestAnimationFrame) 주사율 재기. 최근 간격의 가운데값으로 잰다(가끔 긴 멈춤은 무시).
// 120 단계에서 rVFC(화면 박자에 묶임)로 카메라 120장을 다 받을 수 있는지 가르는 데 쓴다.
export function createRateMeter({ size = 31 } = {}) {
  let last = null;
  const gaps = [];
  return {
    push(t) {
      if (last !== null && t > last) { gaps.push(t - last); if (gaps.length > size) gaps.shift(); }
      if (last === null || t > last) last = t;
    },
    get hz() {
      if (!gaps.length) return 0;
      const s = gaps.slice().sort((a, b) => a - b);
      const mid = s[s.length >> 1];
      return mid > 0 ? 1000 / mid : 0;
    },
    reset() { last = null; gaps.length = 0; },
  };
}
