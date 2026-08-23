import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { ep, readJson, exists } from '../core/paths.ts';
import { renderEpisode, cleanChunks } from '../render/render.ts';
import { nextEpisodeNumber } from '../script/ledger.ts';
import type { Timeline } from '../core/types.ts';

/** `npm run render -- --ep N [--preview 60] [--concurrency 6]` */
async function main() {
  loadEnv();
  const args = parseArgs();
  const n = num(args, 'ep', nextEpisodeNumber() - 1);

  if (!exists(ep.timeline(n))) fail(`No timeline for episode ${n}. Run: npm run build -- --ep ${n}`);
  const timeline = readJson<Timeline>(ep.timeline(n));

  if (args.flags.has('clean')) cleanChunks(n);

  const preview = args.values['preview'] ? Number(args.values['preview']) : undefined;
  if (preview) log.warn(`Preview mode — rendering the first ${preview}s only.`);

  await renderEpisode({
    episodeNumber: n,
    timeline,
    concurrency: args.values['concurrency'] ? Number(args.values['concurrency']) : undefined,
    chunkSeconds: args.values['chunk'] ? Number(args.values['chunk']) : undefined,
    force: args.flags.has('force'),
    previewSeconds: preview,
  });
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
