// 카메라가 켜져 있는데 새 프레임이 limitMs 넘게 안 들어오면 멈춘 것으로 본다.
export function isStalled({ running, newestT, startedAt, now, limitMs = 2000, firstMs = 4000 }) {
  if (!running) return false;
  if (newestT === null || newestT === undefined) return now - startedAt > firstMs;
  return now - newestT > limitMs;
}
