import path from 'node:path';
import { log } from '../core/log.ts';
import { ep, writeJson, exists } from '../core/paths.ts';
import { loadRig } from '../art/rig.ts';
import { pickMusicBed } from '../audio/library.ts';
import { preparePublicDir, publicDirFor, toPublicPath } from './publicDir.ts';
import { clipSeconds } from '../art/motion.ts';
import type {
  Episode, RigAsset, ShowConfig, Timeline, TimelineLine, TimelineScene, VoiceClip,
} from '../core/types.ts';

/** Air before the first line of a scene, so a cut is never on a word. */
const SCENE_LEAD_IN = 0.45;
/** Air after the last line, so the cut lands after the beat, not on it. */
const SCENE_TAIL_OUT = 0.6;

const sec = (s: number, fps: number) => Math.max(1, Math.round(s * fps));

export interface BuildTimelineInput {
  episode: Episode;
  cfg: ShowConfig;
  clips: VoiceClip[];
  backgrounds: Record<string, string>;
  veoClips?: Record<string, string>;
}

export function buildTimeline(input: BuildTimelineInput): Timeline {
  const { episode, cfg, clips, backgrounds } = input;
  const { fps, width, height } = cfg.format;
  const n = episode.episodeNumber;

  preparePublicDir(n);

  // Index clips so scene assembly is a lookup, not a scan.
  const clipIndex = new Map<string, VoiceClip>();
  for (const c of clips) clipIndex.set(`${c.sceneId}#${c.lineIndex}`, c);

  const scenes: TimelineScene[] = [];
  let cursor = 0;

  for (const scene of episode.scenes) {
    const isVeo = scene.motion === 'veo';
    const veoFile = input.veoClips?.[scene.id];
    const lines: TimelineLine[] = [];

    let offset = isVeo ? 0 : SCENE_LEAD_IN;

    scene.lines.forEach((line, i) => {
      const clip = clipIndex.get(`${scene.id}#${i}`);
      if (!clip) {
        log.warn(`No audio for ${scene.id} line ${i} — dropping it from the timeline.`);
        return;
      }
      lines.push({
        speaker: line.speaker,
        text: line.text,
        emotion: line.emotion,
        startFrame: sec(offset, fps),
        durationInFrames: sec(clip.durationSec, fps),
        audioSrc: toPublicPath(clip.file, n),
        mouthCues: clip.mouthCues,
        words: clip.words,
      });
      offset += clip.durationSec;
    });

    const spoken = offset + (isVeo ? 0 : SCENE_TAIL_OUT);
    // OffthreadVideo does not loop, so a generated-video scene must never
    // outlive its clip. Clip length depends on the motion provider.
    const sceneSeconds = isVeo
      ? Math.min(clipSeconds(cfg), Math.max(scene.wordlessSeconds || 6, 4))
      : spoken;
    const durationInFrames = sec(sceneSeconds, fps);

    const bg = backgrounds[scene.id];
    if (!bg) throw new Error(`No background plate for scene ${scene.id}`);

    scenes.push({
      id: scene.id,
      heading: scene.heading,
      startFrame: cursor,
      durationInFrames,
      backgroundSrc: toPublicPath(bg, n),
      staging: scene.staging,
      shot: scene.shot,
      motion: scene.motion,
      videoSrc: isVeo && veoFile && exists(veoFile) ? toPublicPath(veoFile, n) : null,
      camera: scene.camera,
      timeOfDay: scene.timeOfDay,
      transitionOut: scene.transitionOut,
      lines,
    });

    cursor += durationInFrames;
  }

  // Rigs for everyone who actually appears.
  const appearing = new Set(scenes.flatMap((s) => s.staging));
  const rigs: Record<string, RigAsset> = {};
  for (const id of appearing) {
    const rig = loadRig(id);
    if (!rig) { log.warn(`No rig for "${id}" — they will not be drawn. Run: npm run art`); continue; }
    rigs[id] = {
      ...rig,
      bodies: Object.fromEntries(Object.entries(rig.bodies).map(([k, v]) => [k, toPublicPath(v, n)])),
      mouths: Object.fromEntries(Object.entries(rig.mouths).map(([k, v]) => [k, toPublicPath(v as string, n)])),
      eyesOpen: toPublicPath(rig.eyesOpen, n),
      eyesClosed: toPublicPath(rig.eyesClosed, n),
    };
  }

  const bed = pickMusicBed([cfg.series.tone, ...cfg.series.themes, episode.themeStatement]);

  const timeline: Timeline = {
    episodeNumber: n,
    title: episode.title,
    fps,
    width,
    height,
    durationInFrames: cursor + sec(cfg.format.creditsSeconds, fps),
    scenes,
    rigs,
    musicSrc: bed ? toPublicPath(bed.file, n) : null,
    captions: cfg.captions,
  };

  writeJson(ep.timeline(n), timeline);
  // Also inside the public dir, so Remotion Studio can load an episode with
  // `npm run studio -- --public-dir out/ep-NNN/public` and no input props.
  writeJson(path.join(publicDirFor(n), 'timeline.json'), timeline);

  const minutes = timeline.durationInFrames / fps / 60;
  log.ok(`Timeline: ${scenes.length} scenes, ${minutes.toFixed(1)} min, ${timeline.durationInFrames} frames`);
  if (minutes < 8) {
    log.warn(`Under 8 minutes — you lose mid-roll ad placement. Raise format.targetMinutes or scenesPerAct.`);
  }
  if (bed) log.dim(`score: ${path.basename(bed.file)}`);
  return timeline;
}
