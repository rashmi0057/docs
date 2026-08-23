import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { readJson, exists, writeJson } from '../core/paths.ts';
import { voiceManifestPath } from '../voice/record.ts';
import { lipsync } from '../lipsync/index.ts';
import { rhubarbAvailable } from '../lipsync/rhubarb.ts';
import { nextEpisodeNumber } from '../script/ledger.ts';
import type { VoiceClip } from '../core/types.ts';

/** `npm run lipsync -- --ep N` — recompute mouth cues without re-recording. */
async function main() {
  loadEnv();
  const args = parseArgs();
  const n = num(args, 'ep', nextEpisodeNumber() - 1);
  const manifest = voiceManifestPath(n);
  if (!exists(manifest)) fail(`No recordings for episode ${n}. Run: npm run voice -- --ep ${n}`);

  log.info((await rhubarbAvailable()) ? 'Using Rhubarb.' : 'Rhubarb not installed — using the estimator.');

  const clips = readJson<VoiceClip[]>(manifest);
  for (const clip of clips) {
    const res = await lipsync(clip.file, clip.text, clip.durationSec);
    clip.mouthCues = res.mouthCues;
    clip.words = res.words;
  }
  writeJson(manifest, clips);
  log.ok(`recomputed mouth cues for ${clips.length} lines`);
  log.dim(`Rebuild the timeline: npm run build -- --ep ${n}`);
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
