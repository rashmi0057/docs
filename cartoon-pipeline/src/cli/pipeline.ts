import path from 'node:path';
import { loadConfig } from '../core/config.ts';
import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { ep, readJson, writeJson, exists, ensureDir } from '../core/paths.ts';
import { generateEpisode } from '../script/generate.ts';
import { checkOriginality, ledgerEntryFor } from '../script/originality.ts';
import { nextEpisodeNumber, upsertLedger } from '../script/ledger.ts';
import { buildAllRigs } from '../art/rig.ts';
import { buildBackgrounds } from '../art/backgrounds.ts';
import { generateVeoClip, veoEnabled, veoPromptFor } from '../art/veo.ts';
import { recordEpisode } from '../voice/record.ts';
import { buildTimeline } from '../build/timeline.ts';
import { renderEpisode } from '../render/render.ts';
import { buildMetadata } from '../publish/metadata.ts';
import { buildThumbnail } from '../publish/thumbnail.ts';
import type { Episode } from '../core/types.ts';

/**
 * `npm run run -- --topic "…"` — the whole thing, end to end.
 *
 * Every stage is resumable: rerunning after a failure picks up from the
 * cached artifacts rather than paying for the same tokens twice. It stops
 * short of uploading on purpose — publishing stays a deliberate act.
 */
async function main() {
  loadEnv();
  const args = parseArgs();
  const cfg = loadConfig();
  const n = num(args, 'ep', nextEpisodeNumber());
  const force = args.flags.has('force');
  const started = Date.now();

  log.step(`Episode ${n} — ${cfg.series.title}`);

  /* 1 — script ------------------------------------------------------- */
  let episode: Episode;
  if (exists(ep.script(n)) && !force) {
    episode = readJson<Episode>(ep.script(n));
    log.dim(`script cached: "${episode.title}"`);
  } else {
    episode = await generateEpisode({ cfg, episodeNumber: n, topic: args.values['topic'] });
    const report = await checkOriginality(episode, cfg);
    log.info(`narrative score ${report.narrativeScore}/10 — ${report.critique}`);
    for (const i of report.issues) (i.severity === 'block' ? log.err : log.warn)(i.message);
    if (!report.passed && !args.flags.has('allow-fail')) {
      writeJson(ep.script(n).replace('.json', '.rejected.json'), episode);
      fail('Originality gate failed. Rerun with a different --topic, or pass --allow-fail.');
    }
    writeJson(ep.script(n), episode);
    upsertLedger(ledgerEntryFor(episode));
  }

  /* 2 — art ---------------------------------------------------------- */
  await buildAllRigs(cfg, args.flags.has('force-rigs'));
  const backgrounds = await buildBackgrounds(episode, cfg, force);
  writeJson(path.join(ep.root(n), 'backgrounds.json'), backgrounds);

  const veoClips: Record<string, string> = {};
  const veoScenes = episode.scenes.filter((s) => s.motion === 'veo');
  if (veoScenes.length && veoEnabled()) {
    const dir = ensureDir(path.join(ep.root(n), 'veo'));
    for (const scene of veoScenes) {
      try {
        veoClips[scene.id] = await generateVeoClip({
          prompt: veoPromptFor(scene, cfg),
          imageFile: backgrounds[scene.id],
          negativePrompt: cfg.artStyle.negative,
          outFile: path.join(dir, `${scene.id}.mp4`),
        });
      } catch (err) {
        log.warn(`Veo failed for ${scene.id} — falling back to the still plate. ${err instanceof Error ? err.message : ''}`);
      }
    }
    writeJson(path.join(ep.root(n), 'veo-clips.json'), veoClips);
  }

  /* 3 — voice -------------------------------------------------------- */
  const clips = await recordEpisode(episode, cfg, { force });

  /* 4 — timeline ----------------------------------------------------- */
  const timeline = buildTimeline({ episode, cfg, clips, backgrounds, veoClips });

  /* 5 — listing (before render, so a bad title costs no render time) -- */
  const metadata = await buildMetadata(episode, timeline, cfg, { disclose: args.flags.has('disclose') });
  await buildThumbnail(n, metadata, cfg, force);

  if (args.flags.has('no-render')) {
    log.ok('Stopping before render (--no-render).');
    return;
  }

  /* 6 — render ------------------------------------------------------- */
  const preview = args.values['preview'] ? Number(args.values['preview']) : undefined;
  const out = await renderEpisode({
    episodeNumber: n,
    timeline,
    force,
    previewSeconds: preview,
    concurrency: args.values['concurrency'] ? Number(args.values['concurrency']) : undefined,
  });

  log.step(`Episode ${n} finished in ${((Date.now() - started) / 60000).toFixed(1)} min`);
  log.info(`  video   ${out}`);
  log.info(`  thumb   ${ep.thumbnail(n)}`);
  log.info(`  review  ${ep.review(n)}`);
  log.info('');
  log.info(`Watch it, tick the review sheet, then:  npm run publish -- --ep ${n} --privacy unlisted`);
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
