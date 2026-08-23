import React, { useMemo } from 'react';
import { Img, staticFile, useCurrentFrame, useVideoConfig, interpolate } from 'remotion';
import type { MouthCue, RigAsset, Viseme } from '../../../src/core/types.ts';
import { isBlinking, hash01 } from '../util/random.ts';

/*
 * A 2D puppet: one body sprite for the emotion, an eye patch that swaps for
 * blinks, and a mouth patch that swaps per viseme. On top of that sit the
 * things that separate "animation" from "a picture with a moving mouth":
 * breathing, a talk bob, weight shift, and a settle when a line starts.
 */

export interface PuppetProps {
  rig: RigAsset;
  emotion: string;
  /** Frames since this character's current line began; null when silent. */
  speakingSinceFrame: number | null;
  mouthCues: MouthCue[];
  /** 0..1 horizontal position within the stage. */
  x: number;
  /** Character height as a fraction of frame height. */
  heightFraction: number;
  /** Flip so two characters can face each other. */
  faceLeft?: boolean;
  seed: string;
}

function visemeAt(cues: MouthCue[], t: number): Viseme {
  // Cues are ordered; a linear scan is fine at these sizes and avoids the
  // allocation a binary search wrapper would cost per frame.
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]!;
    if (t >= c.start && t < c.end) return c.value;
  }
  return 'X';
}

export const Puppet: React.FC<PuppetProps> = ({
  rig, emotion, speakingSinceFrame, mouthCues, x, heightFraction, faceLeft, seed,
}) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();

  const speaking = speakingSinceFrame !== null;
  const talkTime = speaking ? speakingSinceFrame / fps : 0;

  const bodySrc = rig.bodies[emotion] ?? rig.bodies['neutral'] ?? Object.values(rig.bodies)[0];
  const viseme = speaking ? visemeAt(mouthCues, talkTime) : 'X';
  const mouthSrc = rig.mouths[viseme] ?? rig.mouths['X'];
  const blinking = isBlinking(frame, fps, seed);
  const eyeSrc = blinking ? rig.eyesClosed : rig.eyesOpen;

  const phase = hash01(seed) * Math.PI * 2;

  // Breathing: a slow vertical scale about the feet. Tiny, but its absence
  // is what makes a still character read as a cardboard cutout.
  const breath = Math.sin((frame / fps) * 1.05 + phase) * 0.006;

  // Weight shift: a very slow lateral sway on a different period, so it
  // never lines up with the breath and turns into a bounce.
  const sway = Math.sin((frame / fps) * 0.42 + phase * 1.7) * 0.9;

  // Talk bob: small head-and-shoulders motion while a line is running,
  // scaled by how open the mouth is, so emphasis moves the body.
  const openness = speaking ? ({ D: 1, C: 0.7, H: 0.6, E: 0.5, F: 0.35, B: 0.25, G: 0.2, A: 0, X: 0 } as const)[viseme] ?? 0 : 0;
  const bob = speaking ? -openness * 3.2 + Math.sin((frame / fps) * 7.4 + phase) * 0.8 : 0;

  // Settle: a character "takes the floor" at the top of their line.
  const settle = speaking
    ? interpolate(speakingSinceFrame!, [0, fps * 0.35], [0.985, 1], { extrapolateRight: 'clamp' })
    : 1;

  const bodyHeight = height * heightFraction;
  const anchors = rig.anchors;

  const style = useMemo<React.CSSProperties>(() => ({
    position: 'absolute',
    left: `${x * 100}%`,
    bottom: 0,
    height: bodyHeight,
    transform: [
      `translateX(calc(-50% + ${sway}px))`,
      `translateY(${bob}px)`,
      `scale(${settle * (1 + breath)}, ${settle * (1 - breath)})`,
      faceLeft ? 'scaleX(-1)' : '',
    ].join(' '),
    transformOrigin: 'bottom center',
    willChange: 'transform',
  }), [x, bodyHeight, sway, bob, settle, breath, faceLeft]);

  if (!bodySrc) return null;

  return (
    <div style={style}>
      <Img src={staticFile(bodySrc)} style={{ height: '100%', width: 'auto', display: 'block' }} />

      {eyeSrc ? (
        <Img
          src={staticFile(eyeSrc)}
          style={{
            position: 'absolute',
            left: `${anchors.eyes.x * 100}%`,
            top: `${anchors.eyes.y * 100}%`,
            width: `${anchors.eyes.scale * 100}%`,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'none',
          }}
        />
      ) : null}

      {mouthSrc ? (
        <Img
          src={staticFile(mouthSrc)}
          style={{
            position: 'absolute',
            left: `${anchors.mouth.x * 100}%`,
            top: `${anchors.mouth.y * 100}%`,
            width: `${anchors.mouth.scale * 100}%`,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'none',
          }}
        />
      ) : null}
    </div>
  );
};
