import path from 'node:path';
import { loadConfig } from '../core/config.ts';
import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { ep, readJson, exists } from '../core/paths.ts';
import { buildTimeline } from '../build/timeline.ts';
import { voiceManifestPath } from '../voice/record.ts';
import { nextEpisodeNumber } from '../script/ledger.ts';
import type { Episode, VoiceClip } from '../core/types.ts';

/** `npm run build -- --ep N` — assembles the frame-accurate timeline. */
async function main() {
  loadEnv();
  const args = parseArgs();
  const cfg = loadConfig();
  const n = num(args, 'ep', nextEpisodeNumber() - 1);

  if (!exists(ep.script(n))) fail(`No script for episode ${n}. Run: npm run script`);
  if (!exists(voiceManifestPath(n))) fail(`No recordings for episode ${n}. Run: npm run voice -- --ep ${n}`);

  const bgFile = path.join(ep.root(n), 'backgrounds.json');
  if (!exists(bgFile)) fail(`No backgrounds for episode ${n}. Run: npm run art -- --ep ${n}`);

  const veoFile = path.join(ep.root(n), 'veo-clips.json');

  buildTimeline({
    episode: readJson<Episode>(ep.script(n)),
    cfg,
    clips: readJson<VoiceClip[]>(voiceManifestPath(n)),
    backgrounds: readJson<Record<string, string>>(bgFile),
    veoClips: exists(veoFile) ? readJson<Record<string, string>>(veoFile) : {},
  });

  log.info(`\n  Preview it:  npm run studio -- --public-dir out/ep-${String(n).padStart(3, '0')}/public`);
  log.info(`  Render it:   npm run render -- --ep ${n}`);
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
