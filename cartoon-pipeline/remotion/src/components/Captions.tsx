import React from 'react';
import { useCurrentFrame, useVideoConfig, interpolate } from 'remotion';
import { THEME } from '../util/theme.ts';
import type { TimelineLine } from '../../../src/core/types.ts';

/*
 * Burned-in captions. Worth the effort: a large share of watch time happens
 * muted, and word-level highlighting measurably holds attention on long
 * videos. Captions are chunked to a few words so the eye lands in one hop.
 */

interface Cue { words: string[]; start: number; end: number; activeIndex: (t: number) => number }

function chunkLine(line: TimelineLine, maxWords: number): Cue[] {
  const cues: Cue[] = [];
  for (let i = 0; i < line.words.length; i += maxWords) {
    const slice = line.words.slice(i, i + maxWords);
    if (!slice.length) continue;
    const start = slice[0]!.start;
    const end = slice[slice.length - 1]!.end;
    cues.push({
      words: slice.map((w) => w.word),
      start,
      end,
      activeIndex: (t: number) => {
        for (let k = slice.length - 1; k >= 0; k--) if (t >= slice[k]!.start) return k;
        return 0;
      },
    });
  }
  return cues;
}

export const Captions: React.FC<{
  line: TimelineLine;
  style: 'karaoke' | 'block' | 'off';
  maxWordsPerCue: number;
}> = ({ line, style, maxWordsPerCue }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (style === 'off' || !line.words.length) return null;

  const t = frame / fps;
  const cues = chunkLine(line, maxWordsPerCue);
  const cue = cues.find((c) => t >= c.start && t < c.end) ?? (t < (cues[0]?.start ?? 0) ? cues[0] : cues.at(-1));
  if (!cue) return null;

  const active = style === 'karaoke' ? cue.activeIndex(t) : -1;
  const pop = interpolate(t - cue.start, [0, 0.12], [0.94, 1], { extrapolateRight: 'clamp', extrapolateLeft: 'clamp' });

  return (
    <div
      style={{
        position: 'absolute',
        bottom: '7%',
        left: 0,
        right: 0,
        display: 'flex',
        justifyContent: 'center',
        gap: '0.35em',
        flexWrap: 'wrap',
        padding: '0 8%',
        fontFamily: THEME.captionFont,
        fontWeight: 800,
        fontSize: 62,
        lineHeight: 1.15,
        textAlign: 'center',
        transform: `scale(${pop})`,
        // A stroke plus a drop shadow keeps text readable over any plate,
        // which a semi-transparent box behind the text does not.
        WebkitTextStroke: `9px ${THEME.captionStroke}`,
        paintOrder: 'stroke fill',
        filter: 'drop-shadow(0 6px 10px rgba(0,0,0,0.55))',
      }}
    >
      {cue.words.map((w, i) => (
        <span
          key={`${w}-${i}`}
          style={{
            color: i === active ? THEME.captionActive : THEME.captionColor,
            transform: i === active ? 'translateY(-4px)' : 'none',
            display: 'inline-block',
            transition: 'none',
          }}
        >
          {w}
        </span>
      ))}
    </div>
  );
};
