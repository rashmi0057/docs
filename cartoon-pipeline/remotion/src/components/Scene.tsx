import React from 'react';
import {
  AbsoluteFill, Audio, Img, OffthreadVideo, Sequence, staticFile,
  useCurrentFrame, useVideoConfig, interpolate, Easing,
} from 'remotion';
import { Puppet } from './Puppet.tsx';
import { Captions } from './Captions.tsx';
import { SHOT_SCALE, stageX } from '../util/theme.ts';
import type { ShowConfig, TimelineScene, RigAsset } from '../../../src/core/types.ts';

/*
 * One scene: a background plate with a slow camera move, the staged
 * characters composited on top, their dialogue audio, and captions.
 * Plates are generated 125% oversized so a push-in never hits the edge.
 */

const OVERSCAN = 1.25;

function cameraTransform(
  camera: TimelineScene['camera'],
  progress: number,
): { scale: number; tx: number; ty: number } {
  const e = Easing.inOut(Easing.ease)(progress);
  switch (camera) {
    case 'push-in':  return { scale: 1.0 + e * 0.10, tx: 0, ty: 0 };
    case 'pull-out': return { scale: 1.12 - e * 0.10, tx: 0, ty: 0 };
    case 'pan-left': return { scale: 1.06, tx: (0.5 - e) * 6, ty: 0 };
    case 'pan-right':return { scale: 1.06, tx: (e - 0.5) * 6, ty: 0 };
    default:         return { scale: 1.02, tx: 0, ty: 0 };
  }
}

const TINT: Record<TimelineScene['timeOfDay'], string> = {
  dawn: 'rgba(120,150,200,0.10)',
  day: 'rgba(0,0,0,0)',
  dusk: 'rgba(230,150,60,0.12)',
  night: 'rgba(20,40,90,0.22)',
};

export const SceneView: React.FC<{
  scene: TimelineScene;
  rigs: Record<string, RigAsset>;
  captions: ShowConfig['captions'];
  isFirst: boolean;
  isLast: boolean;
}> = ({ scene, rigs, captions, isFirst, isLast }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const dur = scene.durationInFrames;

  const progress = dur > 1 ? frame / (dur - 1) : 0;
  const cam = cameraTransform(scene.camera, progress);

  // Fades live inside the scene's own duration so the frame maths upstream
  // stays a simple sum. `cut` scenes just don't fade.
  const fadeFrames = Math.round(fps * 0.5);
  const fadeIn = isFirst
    ? interpolate(frame, [0, fps * 1.2], [0, 1], { extrapolateRight: 'clamp' })
    : 1;
  const fadeOut =
    scene.transitionOut === 'fade' || isLast
      ? interpolate(frame, [dur - fadeFrames, dur - 1], [1, 0], { extrapolateLeft: 'clamp' })
      : 1;

  const iris =
    scene.transitionOut === 'irisClose'
      ? interpolate(frame, [dur - fadeFrames, dur - 1], [150, 0], { extrapolateLeft: 'clamp', easing: Easing.in(Easing.ease) })
      : null;

  const wipe =
    scene.transitionOut === 'wipe'
      ? interpolate(frame, [dur - fadeFrames, dur - 1], [100, 0], { extrapolateLeft: 'clamp', easing: Easing.inOut(Easing.ease) })
      : null;

  const heightFraction = SHOT_SCALE[scene.shot] ?? 0.78;

  return (
    <AbsoluteFill
      style={{
        opacity: fadeIn * fadeOut,
        backgroundColor: '#000',
        ...(iris !== null ? { clipPath: `circle(${iris}% at 50% 45%)` } : {}),
        ...(wipe !== null ? { clipPath: `inset(0 ${100 - wipe}% 0 0)` } : {}),
      }}
    >
      {/* Stage: plate and characters share one transform so the camera move
          affects both, instead of characters sliding across the background. */}
      <AbsoluteFill
        style={{
          transform: `scale(${cam.scale}) translate(${cam.tx}%, ${cam.ty}%)`,
          // Bottom origin: characters are anchored to the floor, so scaling
          // from the centre would walk their feet out of the bottom of frame
          // as a push-in progresses.
          transformOrigin: 'center bottom',
          willChange: 'transform',
        }}
      >
        {scene.motion === 'veo' && scene.videoSrc ? (
          <OffthreadVideo
            src={staticFile(scene.videoSrc)}
            muted
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <Img
            src={staticFile(scene.backgroundSrc)}
            style={{
              width: `${OVERSCAN * 100}%`,
              height: `${OVERSCAN * 100}%`,
              objectFit: 'cover',
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
            }}
          />
        )}

        <AbsoluteFill style={{ backgroundColor: TINT[scene.timeOfDay], mixBlendMode: 'multiply' }} />

        {scene.motion === 'puppet'
          ? scene.staging.map((charId, i) => {
              const rig = rigs[charId];
              if (!rig) return null;

              // Find the line currently being spoken by this character, if any.
              const speaking = scene.lines.find(
                (l) => l.speaker === charId && frame >= l.startFrame && frame < l.startFrame + l.durationInFrames,
              );
              // Last emotion this character showed, so they hold a reaction
              // instead of snapping back to neutral the moment they stop.
              const lastOwn = [...scene.lines].reverse().find((l) => l.speaker === charId && frame >= l.startFrame);

              return (
                <Puppet
                  key={charId}
                  rig={rig}
                  emotion={speaking?.emotion ?? lastOwn?.emotion ?? 'neutral'}
                  speakingSinceFrame={speaking ? frame - speaking.startFrame : null}
                  mouthCues={speaking?.mouthCues ?? []}
                  x={stageX(i, scene.staging.length)}
                  heightFraction={heightFraction}
                  faceLeft={scene.staging.length > 1 && i === scene.staging.length - 1}
                  seed={`${scene.id}-${charId}`}
                />
              );
            })
          : null}
      </AbsoluteFill>

      {/* Dialogue audio and captions, each in its own sequence. */}
      {scene.lines.map((line, i) => (
        <Sequence
          key={`${scene.id}-line-${i}`}
          from={line.startFrame}
          durationInFrames={line.durationInFrames}
          name={`${line.speaker}: ${line.text.slice(0, 24)}`}
        >
          <Audio src={staticFile(line.audioSrc)} />
          <Captions line={line} style={captions.style} maxWordsPerCue={captions.maxWordsPerCue} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
