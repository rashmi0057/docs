import fs from 'node:fs';
import { loadConfig } from '../core/config.ts';
import { loadEnv } from '../core/env.ts';
import { parseArgs, num } from '../core/args.ts';
import { log, fail } from '../core/log.ts';
import { ep, writeJson, readJson, exists } from '../core/paths.ts';
import { generateEpisode } from '../script/generate.ts';
import { checkOriginality, ledgerEntryFor } from '../script/originality.ts';
import { nextEpisodeNumber, upsertLedger } from '../script/ledger.ts';
import type { Episode } from '../core/types.ts';

/** `npm run script -- --topic "…"` — writes and gates one episode script. */
async function main() {
  loadEnv();
  const args = parseArgs();
  const cfg = loadConfig();
  const episodeNumber = num(args, 'ep', nextEpisodeNumber());
  const topic = args.values['topic'];

  const scriptFile = ep.script(episodeNumber);
  let episode: Episode;

  if (exists(scriptFile) && !args.flags.has('force')) {
    log.dim(`Reusing ${scriptFile} (--force to rewrite)`);
    episode = readJson<Episode>(scriptFile);
  } else {
    const attempts = num(args, 'attempts', 2);
    let report = null;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      episode = await generateEpisode({ cfg, episodeNumber, topic });

      log.step('Originality gate');
      report = await checkOriginality(episode, cfg);

      log.info(`narrative score: ${report.narrativeScore}/10`);
      log.dim(report.critique);
      if (report.nearestEpisode) {
        log.dim(`closest prior episode: ${report.nearestEpisode.episodeNumber} "${report.nearestEpisode.title}" at ${(report.nearestEpisode.score * 100).toFixed(0)}%`);
      }
      for (const issue of report.issues) {
        issue.severity === 'block' ? log.err(issue.message) : log.warn(issue.message);
      }

      if (report.passed) { log.ok('passed'); break; }
      if (attempt < attempts) log.warn(`Rewriting (attempt ${attempt + 1} of ${attempts})…`);
      else if (!args.flags.has('allow-fail')) {
        writeJson(scriptFile.replace('.json', '.rejected.json'), episode!);
        fail('Script did not pass the originality gate. Rewrite the brief, or pass --allow-fail to proceed anyway.');
      }
    }

    writeJson(scriptFile, episode!);
    writeReviewSheet(episodeNumber, episode!, report);
    upsertLedger(ledgerEntryFor(episode!));
    log.ok(`script → ${scriptFile}`);
  }

  const words = episode!.scenes.flatMap((s) => s.lines).reduce((n, l) => n + l.text.split(/\s+/).length, 0);
  log.info(`\n  "${episode!.title}"`);
  log.dim(`  ${episode!.logline}`);
  log.dim(`  ${episode!.scenes.length} scenes · ${words} words · ~${(words / cfg.format.wordsPerMinuteSpoken).toFixed(0)} min of dialogue`);
}

/**
 * The human review sheet. This is the step that keeps the channel on the
 * right side of YouTube's authenticity rules: a person reads the script and
 * signs off before a single frame renders.
 */
function writeReviewSheet(n: number, episode: Episode, report: Awaited<ReturnType<typeof checkOriginality>> | null): void {
  const lines = [
    `# Review — Episode ${n}: ${episode.title}`,
    '',
    `**Logline** ${episode.logline}`,
    '',
    `**Premise** ${episode.premise}`,
    '',
    `**Theme** ${episode.themeStatement}`,
    '',
    `**Emotional beat** ${episode.emotionalBeat}`,
    '',
    report ? `**Narrative score** ${report.narrativeScore}/10\n\n> ${report.critique}` : '',
    '',
    '## Sign-off',
    '',
    'Tick every box before rendering. This is what makes the channel a show that uses automation,',
    'rather than automated output, and it is the line YouTube actually enforces.',
    '',
    '- [ ] I read the whole script and it is a story, not a template.',
    '- [ ] The jokes land and the ending is earned.',
    '- [ ] Nothing here repeats a previous episode.',
    '- [ ] No claims about real people, health, money, or news events.',
    '- [ ] Advertiser-safe: no profanity, violence, or adult themes.',
    '- [ ] I made at least one edit of my own to this script.',
    '',
    '## Scenes',
    '',
  ];

  for (const scene of episode.scenes) {
    lines.push(`### ${scene.id} · ${scene.heading}`);
    lines.push(`*${scene.purpose}* — ${scene.shot}, ${scene.camera}, ${scene.motion}`);
    lines.push('');
    for (const l of scene.lines) {
      lines.push(`**${l.speaker}** *(${l.emotion})*: ${l.text}`);
    }
    lines.push('');
  }

  fs.writeFileSync(ep.review(n), lines.join('\n'));
  log.ok(`review sheet → ${ep.review(n)}`);
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
