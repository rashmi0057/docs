import React from 'react';
import { AbsoluteFill, Sequence } from 'remotion';
import { SceneView } from './components/Scene.tsx';
import { MusicBed } from './components/Music.tsx';
import { Credits } from './components/Credits.tsx';
import type { Timeline } from '../../src/core/types.ts';

export type EpisodeProps = {
  timeline: Timeline | null;
  bedDb: number;
  duckDb: number;
  creditLines: string[];
};

export const Episode: React.FC<EpisodeProps> = ({ timeline, bedDb, duckDb, creditLines }) => {
  if (!timeline) {
    return (
      <AbsoluteFill style={{ backgroundColor: '#101418', color: '#fff', alignItems: 'center', justifyContent: 'center', fontFamily: 'system-ui', fontSize: 34, textAlign: 'center', padding: 80 }}>
        No timeline loaded.{'\n'}Run `npm run build -- --ep N`, then
        {' '}`npm run studio -- --public-dir out/ep-00N/public`.
      </AbsoluteFill>
    );
  }

  const creditsStart = timeline.scenes.reduce((n, s) => n + s.durationInFrames, 0);
  const creditsDuration = Math.max(1, timeline.durationInFrames - creditsStart);

  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>
      {timeline.scenes.map((scene, i) => (
        <Sequence
          key={scene.id}
          from={scene.startFrame}
          durationInFrames={scene.durationInFrames}
          name={`${scene.id} · ${scene.heading}`}
        >
          <SceneView
            scene={scene}
            rigs={timeline.rigs}
            captions={timeline.captions}
            isFirst={i === 0}
            isLast={i === timeline.scenes.length - 1}
          />
        </Sequence>
      ))}

      <Sequence from={creditsStart} durationInFrames={creditsDuration} name="Credits">
        <Credits title={timeline.title} episodeNumber={timeline.episodeNumber} lines={creditLines} />
      </Sequence>

      <MusicBed timeline={timeline} bedDb={bedDb} duckDb={duckDb} />
    </AbsoluteFill>
  );
};
