import React from 'react';
import { Composition, staticFile, getStaticFiles } from 'remotion';
import { Episode } from './Episode.tsx';
import type { Timeline } from '../../src/core/types.ts';

/*
 * The timeline is loaded rather than hard-coded so one bundle renders any
 * episode. At render time the CLI passes it as an input prop; in Studio it
 * is fetched from the episode's public dir, which is why you start Studio
 * with `--public-dir out/ep-001/public`.
 */
async function loadTimeline(fromProps: Timeline | null): Promise<Timeline | null> {
  if (fromProps) return fromProps;
  try {
    const res = await fetch(staticFile('timeline.json'));
    if (!res.ok) return null;
    return (await res.json()) as Timeline;
  } catch {
    return null;
  }
}

export const RemotionRoot: React.FC = () => (
  <Composition
    id="Episode"
    component={Episode}
    // Placeholders; calculateMetadata replaces these from the timeline.
    durationInFrames={900}
    fps={30}
    width={1920}
    height={1080}
    defaultProps={{
      timeline: null,
      bedDb: -22,
      duckDb: -14,
      creditLines: [],
    }}
    calculateMetadata={async ({ props }) => {
      const timeline = await loadTimeline(props.timeline);
      if (!timeline) return { props };
      return {
        props: { ...props, timeline },
        durationInFrames: timeline.durationInFrames,
        fps: timeline.fps,
        width: timeline.width,
        height: timeline.height,
      };
    }}
  />
);

// Surfaces a clear error in Studio when the public dir was not passed.
export const hasTimelineStatic = () =>
  getStaticFiles().some((f) => f.name === 'timeline.json');
