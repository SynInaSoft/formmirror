export function framesBytes(frames) {
  if (!frames) return 0;
  let n = 0;
  for (const f of frames) n += f.blob.size;
  return n;
}
