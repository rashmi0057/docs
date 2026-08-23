import fs from 'node:fs';
import { loadConfig } from '../core/config.ts';
import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { ep, readJson, exists } from '../core/paths.ts';
import { buildMetadata, type EpisodeMetadata } from '../publish/metadata.ts';
import { buildThumbnail } from '../publish/thumbnail.ts';
import { authorize, uploadEpisode } from '../publish/youtube.ts';
import { nextEpisodeNumber, readLedger, upsertLedger } from '../script/ledger.ts';
import type { Episode, Timeline } from '../core/types.ts';

/**
 * `npm run publish -- --ep N [--privacy unlisted] [--at 2026-09-01T15:00:00Z]`
 *
 * Defaults to a private upload. Making it public is a deliberate flag,
 * because the review gate exists to be used.
 */
async function main() {
  loadEnv();
  const args = parseArgs();

  if (args.flags.has('auth')) { await authorize(); return; }

  const cfg = loadConfig();
  const n = num(args, 'ep', nextEpisodeNumber() - 1);

  if (!exists(ep.script(n))) fail(`No script for episode ${n}.`);
  if (!exists(ep.timeline(n))) fail(`No timeline for episode ${n}.`);

  const episode = readJson<Episode>(ep.script(n));
  const timeline = readJson<Timeline>(ep.timeline(n));

  const metadata: EpisodeMetadata =
    exists(ep.metadata(n)) && !args.flags.has('force')
      ? readJson<EpisodeMetadata>(ep.metadata(n))
      : await buildMetadata(episode, timeline, cfg, { disclose: args.flags.has('disclose') });

  await buildThumbnail(n, metadata, cfg, args.flags.has('force'));

  const videoFile = ep.video(n);
  if (!exists(videoFile)) fail(`No rendered video for episode ${n}. Run: npm run render -- --ep ${n}`);

  const privacy = (args.values['privacy'] ?? 'private') as 'private' | 'unlisted' | 'public';

  if (args.flags.has('dry-run')) {
    log.step('Dry run — nothing will be uploaded');
    log.info(`title: ${metadata.title}`);
    log.info(`privacy: ${privacy}${args.values['at'] ? ` (scheduled ${args.values['at']})` : ''}`);
    log.info(`video: ${videoFile} (${(fs.statSync(videoFile).size / 1024 / 1024).toFixed(0)} MB)`);
    console.log('\n--- description ---\n' + metadata.description + '\n-------------------');
    log.info(`tags: ${metadata.tags.join(', ')}`);
    return;
  }

  // The review sheet is a hard gate for anything the public can see.
  if (privacy === 'public' && cfg.monetization.requireHumanReview) {
    const review = exists(ep.review(n)) ? fs.readFileSync(ep.review(n), 'utf8') : '';
    const unchecked = (review.match(/- \[ \]/g) ?? []).length;
    if (!review) fail(`No review sheet at ${ep.review(n)}.`);
    if (unchecked > 0) {
      fail(
        `${unchecked} unchecked item(s) in ${ep.review(n)}. Read the episode, tick the boxes, then publish.\n` +
        `  (Set monetization.requireHumanReview to false in the show bible to disable this — but do not.)`,
      );
    }
    log.ok('review sheet signed off');
  }

  const videoId = await uploadEpisode({
    videoFile,
    thumbnailFile: ep.thumbnail(n),
    title: metadata.title,
    description: metadata.description,
    tags: metadata.tags,
    categoryId: metadata.categoryId,
    madeForKids: metadata.madeForKids,
    privacyStatus: privacy,
    publishAt: args.values['at'],
    playlistId: args.values['playlist'] ?? process.env.YOUTUBE_PLAYLIST_ID,
  });

  const entry = readLedger().find((e) => e.episodeNumber === n);
  if (entry) upsertLedger({ ...entry, videoId, publishedAt: new Date().toISOString() });

  log.step('Done');
  log.info(`https://studio.youtube.com/video/${videoId}/edit`);
  log.dim('Check the monetization tab before you make it public.');
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
