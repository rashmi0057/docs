import path from 'node:path';
import { log } from '../core/log.ts';
import { exists } from '../core/paths.ts';
import type { Scene, ShowConfig } from '../core/types.ts';
import { generateVeoClip, veoEnabled, veoPromptFor, VEO_CLIP_SECONDS } from './veo.ts';
import {
  higgsfieldEnabled, run as hfRun, uploadFile as hfUpload,
  extractMediaUrl, downloadTo,
} from './higgsfield.ts';

/*
 * Motion providers — who generates the moving-image shots.
 *
 *   veo        Google Veo 3 via the Gemini API. Billed per second of output.
 *   higgsfield higgsfield.ai, which fronts Sora 2, Veo 3.1, Kling 3.0 and
 *              others on one subscription with real camera controls.
 *   none       Skip AI video entirely; the scene renders as its background
 *              plate with a Remotion camera move, which costs nothing and
 *              is a perfectly good establishing shot.
 *
 * None of these can hold a character on-model for 22 minutes or lip-sync to
 * dialogue you already voiced, so all of them are second unit: wordless
 * establishing shots, montages and action beats only. That rule is enforced
 * upstream in the script stage, not here.
 */

export type MotionProvider = 'none' | 'veo' | 'higgsfield';

export function motionProvider(): MotionProvider {
  const explicit = (process.env.MOTION_PROVIDER ?? '').toLowerCase();
  if (explicit === 'veo' || explicit === 'higgsfield' || explicit === 'none') return explicit;

  // No explicit choice: use whatever is actually configured, preferring
  // Higgsfield because it is a flat subscription rather than metered.
  if (higgsfieldEnabled()) return 'higgsfield';
  if (veoEnabled()) return 'veo';
  return 'none';
}

/**
 * Camera direction as prose. Higgsfield's selling point is deterministic
 * camera control, but its preset ids are not stable across releases, so the
 * move is described in the prompt (which every model understands) and a
 * literal preset can still be passed through show.config higgsfield.arguments.
 */
const CAMERA_PROSE: Record<Scene['camera'], string> = {
  'static': 'locked-off static camera, no movement, subject holds the frame',
  'push-in': 'slow steady dolly push-in toward the subject, no cuts',
  'pull-out': 'slow steady dolly pull-out revealing more of the location, no cuts',
  'pan-left': 'slow smooth pan left across the location, no cuts',
  'pan-right': 'slow smooth pan right across the location, no cuts',
};

export function motionPrompt(scene: Scene, cfg: ShowConfig): string {
  return [
    scene.veoPrompt ?? scene.background,
    '',
    `Setting: ${scene.heading}. Time of day: ${scene.timeOfDay}.`,
    `Camera: ${CAMERA_PROSE[scene.camera]}.`,
    `Visual style: ${cfg.artStyle.prompt}. Animated, not photographic.`,
    'No on-screen text, no subtitles, no watermark. No one speaks to camera.',
  ].join('\n');
}

async function higgsfieldClip(opts: {
  scene: Scene;
  cfg: ShowConfig;
  plateFile?: string;
  outFile: string;
}): Promise<string> {
  const { scene, cfg, plateFile, outFile } = opts;
  const application = process.env.HIGGSFIELD_VIDEO_APPLICATION || cfg.higgsfield.videoApplication;

  if (!application) {
    throw new Error(
      'No Higgsfield video application configured. Pick a model id from https://docs.higgsfield.ai/docs ' +
      'and set HIGGSFIELD_VIDEO_APPLICATION, or higgsfield.videoApplication in the show bible.',
    );
  }

  const args: Record<string, unknown> = {
    prompt: motionPrompt(scene, cfg),
    ...cfg.higgsfield.arguments,
  };
  if (cfg.artStyle.negative) args['negative_prompt'] ??= cfg.artStyle.negative;

  // Image-to-video: conditioning on our own plate is what keeps the generated
  // shot in the same art direction as the rest of the episode.
  if (plateFile && exists(plateFile)) {
    const url = await hfUpload(plateFile);
    args['image_url'] ??= url;
  }

  const result = await hfRun({ application, arguments: args, label: `clip ${scene.id}` });
  const mediaUrl = extractMediaUrl(result, 'video');
  if (!mediaUrl) {
    throw new Error(`Higgsfield completed but no video URL was found in the result for ${scene.id}.`);
  }
  return downloadTo(mediaUrl, outFile);
}

/**
 * Generate the moving-image clip for one scene.
 * Returns null when no provider is configured — the caller falls back to the
 * still plate, which is by design and not an error.
 */
export async function generateSceneClip(opts: {
  scene: Scene;
  cfg: ShowConfig;
  plateFile?: string;
  outFile: string;
}): Promise<string | null> {
  const provider = motionProvider();
  if (provider === 'none') return null;

  if (exists(opts.outFile)) {
    log.dim(`clip cached: ${path.basename(opts.outFile)}`);
    return opts.outFile;
  }

  if (provider === 'higgsfield') {
    return higgsfieldClip(opts);
  }

  return generateVeoClip({
    prompt: veoPromptFor(opts.scene, opts.cfg),
    imageFile: opts.plateFile,
    negativePrompt: opts.cfg.artStyle.negative,
    aspectRatio: '16:9',
    outFile: opts.outFile,
  });
}

/**
 * How long a generated clip is assumed to run. Veo is a fixed 8 seconds;
 * Higgsfield duration depends on the model, so it is read from the configured
 * arguments when present.
 */
export function clipSeconds(cfg: ShowConfig): number {
  if (motionProvider() === 'higgsfield') {
    const raw = cfg.higgsfield.arguments['duration'] ?? cfg.higgsfield.arguments['duration_seconds'];
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
    return 5;   // the common default across Higgsfield's video models
  }
  return VEO_CLIP_SECONDS;
}
