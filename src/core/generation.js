// 카메라 시작 세대 번호. 시작·멈춤마다 올리고, await 뒤에 내 세대가 아직 맞는지 본다
// (그사이 숨김으로 멈췄거나 새 시작이 왔으면 방금 연 카메라를 닫고 조용히 끝낸다).
export function createGeneration() {
  let n = 0;
  return {
    bump() { n++; return n; },
    isCurrent(x) { return x === n; },
  };
}
