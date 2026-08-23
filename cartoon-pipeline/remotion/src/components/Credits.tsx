import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate } from 'remotion';
import { THEME } from '../util/theme.ts';

export const Credits: React.FC<{ title: string; episodeNumber: number; lines: string[] }> = ({
  title, episodeNumber, lines,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const opacity = interpolate(
    frame,
    [0, fps * 0.8, durationInFrames - fps * 0.8, durationInFrames],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  return (
    <AbsoluteFill
      style={{
        backgroundColor: THEME.creditsBg,
        color: '#F4EFE6',
        fontFamily: THEME.captionFont,
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        opacity,
        padding: '0 10%',
      }}
    >
      <div style={{ fontSize: 78, fontWeight: 800, marginBottom: 10 }}>{title}</div>
      <div style={{ fontSize: 34, opacity: 0.7, marginBottom: 40 }}>Episode {episodeNumber}</div>
      {lines.map((l, i) => (
        <div key={i} style={{ fontSize: 24, opacity: 0.6, lineHeight: 1.6 }}>{l}</div>
      ))}
    </AbsoluteFill>
  );
};
