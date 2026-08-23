import { loadEnv } from '../core/env.ts';
import { hasBinary, resolveFfmpeg, rhubarbBin, edgeTtsBin } from '../core/exec.ts';
import { loadConfig } from '../core/config.ts';
import { log } from '../core/log.ts';
import { musicLibrary, sfxLibrary, ensureLibraryDirs } from '../audio/library.ts';
import { printSourceGuide } from '../audio/sources.ts';
import { veoEnabled, veoModel } from '../art/veo.ts';
import { preferredProvider } from '../art/providers.ts';
import { freesoundKey } from '../audio/freesound.ts';

/** `npm run doctor` — tells you exactly what will and will not work. */
async function main() {
  loadEnv();
  ensureLibraryDirs();

  log.step('Required');
  const key = Boolean(process.env.GEMINI_API_KEY);
  key ? log.ok('GEMINI_API_KEY set') : log.err('GEMINI_API_KEY missing — nothing will run. https://aistudio.google.com/apikey');

  const ffPath = await resolveFfmpeg();
  const ff = await hasBinary(ffPath);
  ff
    ? log.ok(`ffmpeg found (${ffPath === 'ffmpeg' ? 'system' : ffPath})`)
    : log.err('ffmpeg missing — needed to join render chunks. https://ffmpeg.org/download.html');

  log.step('Optional but recommended');
  const rh = await hasBinary(rhubarbBin());
  rh
    ? log.ok('rhubarb found — real audio-driven lip-sync')
    : log.warn('rhubarb missing — falling back to the built-in estimator. https://github.com/DanielSWolf/rhubarb-lip-sync/releases');

  const edge = await hasBinary(edgeTtsBin());
  edge
    ? log.ok('edge-tts found — free fallback voices available')
    : log.warn('edge-tts missing — no fallback if the Gemini TTS quota runs out. Install: pip install edge-tts');

  log.step('Configuration');
  try {
    const cfg = loadConfig();
    log.ok(`show bible valid — "${cfg.series.title}", ${cfg.characters.length} characters`);
    log.dim(`text: ${cfg.models.text}`);
    log.dim(`image: ${cfg.models.image} (provider: ${preferredProvider()})`);
    log.dim(`tts: ${cfg.models.tts}`);
    const total = cfg.format.scenesPerAct.reduce((a, b) => a + b, 0);
    log.dim(`format: ${cfg.format.targetMinutes} min, ${total} scenes, ${cfg.format.width}x${cfg.format.height}@${cfg.format.fps}`);
    if (cfg.format.targetMinutes < 8) log.warn('Under 8 minutes means no mid-roll ads.');
  } catch (err) {
    log.err(`show bible invalid: ${err instanceof Error ? err.message : String(err)}`);
  }

  log.step('Veo 3');
  if (veoEnabled()) {
    log.ok(`enabled — ${veoModel()}`);
    log.warn('Veo bills per second of generated video through the Gemini API. A Google AI Pro subscription covers the Gemini app and Flow, not the API.');
  } else {
    log.dim('disabled (VEO_ENABLED=true to turn on). Everything renders through the puppet system at no extra cost.');
  }

  log.step('Audio library');
  const music = musicLibrary();
  const sfx = sfxLibrary();
  const unlicensed = [...music, ...sfx].filter((t) => !t.license).length;

  music.length
    ? log.ok(`${music.length} music track(s) in assets/music`)
    : log.warn('assets/music is empty — episodes will render without a score.');
  log.info(`${sfx.length} sound effect(s) in assets/sfx`);
  if (unlicensed) log.warn(`${unlicensed} file(s) have no .json licence sidecar — you cannot prove those are cleared.`);
  freesoundKey() ? log.ok('FREESOUND_API_KEY set — CC0 sound effects can be fetched automatically') : log.dim('FREESOUND_API_KEY not set (optional)');

  if (!music.length) {
    log.step('Where to get music that will not get your video claimed');
    console.log(printSourceGuide('music'));
  }

  log.step('Ready?');
  if (key && ff) log.ok('Run: npm run run -- --topic "your idea"');
  else log.err('Fix the errors above first.');
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
