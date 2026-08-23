import React, { useMemo } from 'react';
import { Audio, staticFile, useVideoConfig, interpolate } from 'remotion';
import type { Timeline } from '../../../src/core/types.ts';

const dbToLinear = (db: number) => Math.pow(10, db / 20);

/**
 * Music bed with sidechain-style ducking. The bed drops under dialogue and
 * comes back up in the gaps, which is the difference between a score and a
 * loop fighting the voices. Ramps are ~0.35 s so the duck is not audible
 * as a pump.
 */
export const MusicBed: React.FC<{ timeline: Timeline; bedDb: number; duckDb: number }> = ({
  timeline, bedDb, duckDb,
}) => {
  const { fps } = useVideoConfig();

  // Absolute speaking ranges, merged so overlapping lines duck once.
  const ranges = useMemo(() => {
    const raw: [number, number][] = [];
    for (const scene of timeline.scenes) {
      for (const line of scene.lines) {
        raw.push([scene.startFrame + line.startFrame, scene.startFrame + line.startFrame + line.durationInFrames]);
      }
    }
    raw.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of raw) {
      const last = merged.at(-1);
      if (last && r[0] <= last[1] + fps * 0.5) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }
    return merged;
  }, [timeline, fps]);

  const bed = dbToLinear(bedDb);
  const ducked = dbToLinear(bedDb + duckDb);
  const ramp = Math.max(1, Math.round(fps * 0.35));

  if (!timeline.musicSrc) return null;

  return (
    <Audio
      src={staticFile(timeline.musicSrc)}
      loop
      volume={(frame) => {
        // Fade the whole bed up at the top and out over the credits.
        const master = interpolate(
          frame,
          [0, fps * 2, timeline.durationInFrames - fps * 3, timeline.durationInFrames],
          [0, 1, 1, 0],
          { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
        );
        for (const [start, end] of ranges) {
          if (frame >= start - ramp && frame <= end + ramp) {
            const v = frame < start
              ? interpolate(frame, [start - ramp, start], [bed, ducked])
              : frame > end
                ? interpolate(frame, [end, end + ramp], [ducked, bed])
                : ducked;
            return v * master;
          }
        }
        return bed * master;
      }}
    />
  );
};
