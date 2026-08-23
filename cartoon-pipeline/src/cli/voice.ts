import { loadConfig } from '../core/config.ts';
import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { ep, readJson, exists } from '../core/paths.ts';
import { recordEpisode } from '../voice/record.ts';
import { nextEpisodeNumber } from '../script/ledger.ts';
import type { Episode } from '../core/types.ts';

/** `npm run voice -- --ep N` — records every line and derives mouth cues. */
async function main() {
  loadEnv();
  const args = parseArgs();
  const cfg = loadConfig();
  const n = num(args, 'ep', nextEpisodeNumber() - 1);

  if (!exists(ep.script(n))) fail(`No script for episode ${n}. Run: npm run script`);
  const episode = readJson<Episode>(ep.script(n));

  await recordEpisode(episode, cfg, { force: args.flags.has('force') });
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
