/** Deterministic hash → 0..1. Same seed always gives the same value, which
 *  is what keeps blinks and idle motion identical across render chunks. */
export function hash01(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/**
 * Blink schedule for a character. Humans blink every 2–6 seconds; doing it
 * on a deterministic pseudo-random schedule avoids the metronome look you
 * get from a fixed interval.
 */
export function isBlinking(frame: number, fps: number, seed: string): boolean {
  const BLINK_FRAMES = Math.max(2, Math.round(fps * 0.09));
  let t = hash01(seed) * 3 * fps;
  let i = 0;
  while (t < frame + BLINK_FRAMES) {
    if (frame >= t && frame < t + BLINK_FRAMES) return true;
    const gap = 2 + hash01(`${seed}-${i++}`) * 4.5;
    t += gap * fps;
  }
  return false;
}
