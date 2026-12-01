export function framesBytes(frames) {
  if (!frames) return 0;
  let n = 0;
  for (const f of frames) n += f.blob.size;
  return n;
}

// 실제로 잡고 있는 크기. 되돌려보기 프레임은 링버퍼와 같은 조각을 가리키므로
// 링버퍼에서 이미 빠진 것(가장 오래된 링 프레임보다 앞선 것)만 더한다.
export function usedBytes(ring, frames) {
  let n = ring.bytes;
  if (!frames) return n;
  const oldest = ring.oldestT;
  for (const f of frames) if (oldest === null || f.t < oldest) n += f.blob.size;
  return n;
}

// 화질을 낮춰도 이미 쌓인 큰 프레임은 링버퍼가 한 바퀴 돌 때까지 남는다.
// 그래서 한 번 낮춘 뒤 cooldownMs 동안은 다시 낮추지 않는다(매 화면마다 연달아 낮추던 문제).
export function createMemoryGuard({ cap, cooldownMs }) {
  let lastAt = null;
  return {
    shouldLower(used, now) {
      if (used <= cap) return false;
      if (lastAt !== null && now - lastAt < cooldownMs) return false;
      lastAt = now;
      return true;
    },
    reset() { lastAt = null; },
  };
}
