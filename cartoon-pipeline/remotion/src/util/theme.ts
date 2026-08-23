/** Layout constants shared by the scene and caption components. */
export const THEME = {
  captionFont: '"Baloo 2", "Comic Neue", system-ui, sans-serif',
  captionColor: '#FFFFFF',
  captionActive: '#FFD84D',
  captionStroke: '#101418',
  creditsBg: '#0E1418',
} as const;

/** Character height as a fraction of frame height, per shot size. */
export const SHOT_SCALE: Record<string, number> = {
  wide: 0.52,
  mid: 0.78,
  'two-shot': 0.70,
  close: 1.35,
  insert: 0.60,
};

/** Horizontal positions (0..1) for 1..4 characters on screen. */
export const STAGE_POSITIONS: Record<number, number[]> = {
  1: [0.5],
  2: [0.31, 0.69],
  3: [0.2, 0.5, 0.8],
  4: [0.15, 0.38, 0.62, 0.85],
};

export function stageX(index: number, total: number): number {
  const row = STAGE_POSITIONS[Math.min(total, 4)] ?? STAGE_POSITIONS[4]!;
  return row[Math.min(index, row.length - 1)] ?? 0.5;
}
