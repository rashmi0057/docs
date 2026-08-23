import { loadConfig } from '../core/config.ts';
import { GEMINI_VOICES } from '../core/gemini.ts';
import { log } from '../core/log.ts';
import { printSourceGuide } from '../audio/sources.ts';
import { readLedger } from '../script/ledger.ts';
import { parseArgs } from '../core/args.ts';

/** `npm run bible` — the show at a glance, plus where free assets come from. */
function main() {
  const args = parseArgs();
  const cfg = loadConfig();

  log.step(cfg.series.title);
  log.info(cfg.series.logline);
  log.dim(`tone: ${cfg.series.tone}`);
  log.dim(`audience: ${cfg.series.audience}`);

  log.step('Cast');
  for (const c of cfg.characters) {
    log.group(`${c.name} (${c.id}) — ${c.role}, ${c.pronouns}`);
    log.dim(c.description);
    log.dim(`voice: ${c.voice.provider}/${c.voice.name} — ${c.voice.styleDirection}`);
    log.end();
  }

  log.step('Episodes so far');
  const ledger = readLedger();
  if (!ledger.length) log.dim('none yet');
  for (const e of ledger) {
    log.info(`${String(e.episodeNumber).padStart(3, '0')}  ${e.title}${e.videoId ? `  → https://youtu.be/${e.videoId}` : ''}`);
    log.dim(`     ${e.premise.slice(0, 110)}`);
  }

  if (args.flags.has('voices')) {
    log.step('Gemini TTS voices');
    console.log('  ' + GEMINI_VOICES.join(', '));
  }

  if (args.flags.has('sources')) {
    log.step('Free music sources');
    console.log(printSourceGuide('music'));
    log.step('Free sound effect sources');
    console.log(printSourceGuide('sfx'));
  } else {
    log.dim('\n  --sources for free asset sources, --voices for the TTS voice list');
  }
}

main();
