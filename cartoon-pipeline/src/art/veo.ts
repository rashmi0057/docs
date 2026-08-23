import fs from 'node:fs';
import path from 'node:path';
import { gemini, withRetry, sleep } from '../core/gemini.ts';
import { log } from '../core/log.ts';
import { ensureDir, exists } from '../core/paths.ts';
import type { Scene, ShowConfig } from '../core/types.ts';
import { readBase64 } from './image.ts';

/*
 * Veo 3 in this pipeline
 * ----------------------
 * Veo generates ~8 second clips with native audio and genuinely good motion.
 * What it cannot do is keep a character on-model across a 22-minute episode
 * or lip-sync to a script you already wrote and voiced. So it is used the
 * way a real production uses second unit: establishing shots, montages,
 * weather, wordless action — never dialogue.
 *
 * Access note: Veo through the Gemini *API* is billed per second and needs a
 * paid API key; a Google AI Pro/Ultra subscription covers Veo in the Gemini
 * app and Flow, not the API. Set VEO_ENABLED=false (the default) to run the
 * whole pipeline on the puppet renderer with zero Veo spend.
 */

export const VEO_MODELS = {
  quality: 'veo-3.1-generate-preview',
  fast: 'veo-3.1-fast-generate-preview',
} as const;

export function veoEnabled(): boolean {
  return String(process.env.VEO_ENABLED ?? 'false').toLowerCase() === 'true';
}

export function veoModel(): string {
  const tier = (process.env.VEO_TIER ?? 'fast') as keyof typeof VEO_MODELS;
  return process.env.VEO_MODEL || VEO_MODELS[tier] || VEO_MODELS.fast;
}

/** Veo clips are fixed-length; longer beats are covered by looping/holding. */
export const VEO_CLIP_SECONDS = 8;

export interface VeoOptions {
  prompt: string;
  /** Still frame to start from — use the scene's background plate so the
   *  Veo shot matches the rest of the episode's art direction. */
  imageFile?: string;
  negativePrompt?: string;
  aspectRatio?: '16:9' | '9:16';
  outFile: string;
}

export async function generateVeoClip(opts: VeoOptions): Promise<string> {
  if (exists(opts.outFile)) {
    log.dim(`veo clip cached: ${path.basename(opts.outFile)}`);
    return opts.outFile;
  }
  ensureDir(path.dirname(opts.outFile));
  const ai = gemini();

  let operation = await withRetry('veo submit', () =>
    ai.models.generateVideos({
      model: veoModel(),
      prompt: opts.prompt,
      ...(opts.imageFile
        ? { image: { imageBytes: readBase64(opts.imageFile), mimeType: 'image/png' } }
        : {}),
      config: {
        aspectRatio: opts.aspectRatio ?? '16:9',
        numberOfVideos: 1,
        ...(opts.negativePrompt ? { negativePrompt: opts.negativePrompt } : {}),
      },
    }),
  );

  // Video generation is a long-running operation: poll until done.
  const startedAt = Date.now();
  const timeoutMs = 10 * 60 * 1000;
  while (!operation.done) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('Veo generation timed out after 10 minutes.');
    await sleep(10_000);
    log.dim(`veo rendering… ${Math.round((Date.now() - startedAt) / 1000)}s`);
    operation = await withRetry('veo poll', () => ai.operations.getVideosOperation({ operation }));
  }

  if (operation.error) {
    throw new Error(`Veo failed: ${JSON.stringify(operation.error).slice(0, 300)}`);
  }

  const generated = operation.response?.generatedVideos?.[0]?.video;
  if (!generated) throw new Error('Veo returned no video (prompt may have been blocked).');

  await withRetry('veo download', () => ai.files.download({ file: generated, downloadPath: opts.outFile }));

  if (!exists(opts.outFile) || fs.statSync(opts.outFile).size === 0) {
    throw new Error(`Veo download produced no bytes at ${opts.outFile}`);
  }
  log.ok(`veo clip → ${path.basename(opts.outFile)}`);
  return opts.outFile;
}

/** Build the Veo prompt for a scene, folding in the show's art direction. */
export function veoPromptFor(scene: Scene, cfg: ShowConfig): string {
  return [
    scene.veoPrompt ?? scene.background,
    '',
    `Setting: ${scene.heading}. Time of day: ${scene.timeOfDay}.`,
    `Camera: slow ${scene.camera === 'static' ? 'locked-off shot' : scene.camera}.`,
    `Visual style: ${cfg.artStyle.prompt}. Animated, not photographic.`,
    'No on-screen text. No people speaking to camera. No subtitles.',
  ].join('\n');
}
