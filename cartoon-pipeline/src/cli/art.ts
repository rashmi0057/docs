import path from 'node:path';
import { loadConfig } from '../core/config.ts';
import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log } from '../core/log.ts';
import { ep, readJson, exists, ensureDir, writeJson } from '../core/paths.ts';
import { buildAllRigs } from '../art/rig.ts';
import { buildBackgrounds } from '../art/backgrounds.ts';
import { generateVeoClip, veoEnabled, veoPromptFor } from '../art/veo.ts';
import { nextEpisodeNumber } from '../script/ledger.ts';
import type { Episode } from '../core/types.ts';

/** `npm run art -- --ep N` — character rigs, background plates, Veo clips. */
async function main() {
  loadEnv();
  const args = parseArgs();
  const cfg = loadConfig();
  const force = args.flags.has('force');
  const episodeNumber = num(args, 'ep', nextEpisodeNumber() - 1);

  if (!args.flags.has('skip-rigs')) {
    log.step('Building character rigs');
    await buildAllRigs(cfg, force || args.flags.has('force-rigs'));
  }

  const scriptFile = ep.script(episodeNumber);
  if (!exists(scriptFile)) {
    log.warn(`No script for episode ${episodeNumber} — rigs only. Run \`npm run script\` first.`);
    return;
  }
  const episode = readJson<Episode>(scriptFile);

  const backgrounds = await buildBackgrounds(episode, cfg, force);
  writeJson(path.join(ep.root(episodeNumber), 'backgrounds.json'), backgrounds);

  // Veo clips for the wordless scenes, if enabled.
  const veoScenes = episode.scenes.filter((s) => s.motion === 'veo');
  if (veoScenes.length && veoEnabled()) {
    log.step(`Generating ${veoScenes.length} Veo clip(s)`);
    const dir = ensureDir(path.join(ep.root(episodeNumber), 'veo'));
    const clips: Record<string, string> = {};
    for (const scene of veoScenes) {
      try {
        clips[scene.id] = await generateVeoClip({
          prompt: veoPromptFor(scene, cfg),
          imageFile: backgrounds[scene.id],
          negativePrompt: cfg.artStyle.negative,
          aspectRatio: '16:9',
          outFile: path.join(dir, `${scene.id}.mp4`),
        });
      } catch (err) {
        // A failed Veo shot falls back to the still plate with a camera move,
        // which is a perfectly good establishing shot.
        log.warn(`Veo failed for ${scene.id}: ${err instanceof Error ? err.message : String(err)} — using the still plate.`);
      }
    }
    writeJson(path.join(ep.root(episodeNumber), 'veo-clips.json'), clips);
  } else if (veoScenes.length) {
    log.dim(`${veoScenes.length} scene(s) marked for Veo; VEO_ENABLED is off, so they render as plates with a camera move.`);
  }

  log.ok('art complete');
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
