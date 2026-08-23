import path from 'node:path';
import crypto from 'node:crypto';
import { log, progress } from '../core/log.ts';
import { ep, exists } from '../core/paths.ts';
import type { Episode, Scene, ShowConfig } from '../core/types.ts';
import { fitTo, save } from './image.ts';
import { generatePlate } from './providers.ts';

const LIGHT: Record<Scene['timeOfDay'], string> = {
  dawn: 'cool blue pre-dawn light with a thin band of pink on the horizon, long soft shadows',
  day: 'clear midday light, crisp shadows, high contrast',
  dusk: 'warm low golden-hour light raking across the scene, long amber shadows',
  night: 'deep blue night, pools of warm light from practical lamps and windows',
};

const FRAMING: Record<Scene['shot'], string> = {
  wide: 'wide establishing shot, lots of negative space in the middle third where characters will stand',
  mid: 'medium shot, the middle of the frame kept simple and uncluttered',
  close: 'tight background, softly out of focus, simple shapes only',
  'two-shot': 'medium-wide, the centre of frame open for two characters',
  insert: 'close detail of a single object, centred',
};

/** Same location twice in an episode should be the same plate. */
function plateKey(scene: Scene): string {
  return crypto
    .createHash('sha1')
    .update(`${scene.heading}|${scene.background}|${scene.timeOfDay}|${scene.shot}`)
    .digest('hex')
    .slice(0, 10);
}

export function platePrompt(scene: Scene, cfg: ShowConfig): string {
  return [
    `A background plate for a 2D animated cartoon. ${scene.background}`,
    '',
    `Location: ${scene.heading}`,
    `Lighting: ${LIGHT[scene.timeOfDay]}`,
    `Framing: ${FRAMING[scene.shot]}`,
    '',
    `ART STYLE: ${cfg.artStyle.prompt}`,
    `AVOID: ${cfg.artStyle.negative}`,
    '',
    'REQUIREMENTS:',
    '- An empty environment only. Absolutely no people, no characters, no animals.',
    '- No text, no signage with readable words, no watermark, no logo.',
    '- Full-bleed 16:9 landscape composition, nothing important in the outer 8% of the frame.',
    '- Painted as a single flat illustration, not a photo, not a 3D render.',
  ].join('\n');
}

export async function buildBackgrounds(
  episode: Episode,
  cfg: ShowConfig,
  force = false,
): Promise<Record<string, string>> {
  const dir = ep.backgrounds(episode.episodeNumber);
  const bySceneId: Record<string, string> = {};
  const cache = new Map<string, string>();

  log.step(`Painting ${episode.scenes.length} background plates`);
  const bar = progress('plates', episode.scenes.length);

  for (const scene of episode.scenes) {
    const key = plateKey(scene);
    const file = path.join(dir, `plate-${key}.png`);

    if (cache.has(key)) {
      bySceneId[scene.id] = cache.get(key)!;
      bar.tick(`${scene.heading} (reused)`);
      continue;
    }
    if (!exists(file) || force) {
      const { buffer } = await generatePlate({
        model: cfg.models.image,
        prompt: platePrompt(scene, cfg),
        width: cfg.format.width,
        height: cfg.format.height,
        label: `plate ${scene.id}`,
        cfg,
      });
      // Plates are rendered oversized so the camera can push in without
      // hitting the edge of the image.
      save(file, await fitTo(buffer, Math.round(cfg.format.width * 1.25), Math.round(cfg.format.height * 1.25)));
    }
    cache.set(key, file);
    bySceneId[scene.id] = file;
    bar.tick(scene.heading);
  }

  log.ok(`${cache.size} unique plates for ${episode.scenes.length} scenes`);
  return bySceneId;
}
