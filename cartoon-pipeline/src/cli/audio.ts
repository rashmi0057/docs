import path from 'node:path';
import { loadEnv } from '../core/env.ts';
import { parseArgs } from '../core/args.ts';
import { log } from '../core/log.ts';
import { ensureLibraryDirs, musicLibrary, sfxLibrary, attributionLine } from '../audio/library.ts';
import { printSourceGuide } from '../audio/sources.ts';
import { fetchSfx, freesoundKey } from '../audio/freesound.ts';

/**
 * `npm run audio` — inspect the audio library.
 * `npm run audio -- --fetch "door slam,seagulls,footsteps on gravel"`
 */
async function main() {
  loadEnv();
  ensureLibraryDirs();
  const args = parseArgs();

  const fetchList = args.values['fetch'];
  if (fetchList) {
    if (!freesoundKey()) {
      log.err('FREESOUND_API_KEY is not set. Get a free key: https://freesound.org/apiv2/apply/');
      return;
    }
    for (const q of fetchList.split(',').map((s) => s.trim()).filter(Boolean)) {
      const file = await fetchSfx(q);
      file ? log.ok(`${q} → ${file}`) : log.warn(`no CC0 match for "${q}"`);
    }
    return;
  }

  log.step('Music');
  const music = musicLibrary();
  if (!music.length) log.dim('empty');
  for (const t of music) {
    log.info(path.basename(t.file));
    log.dim(t.license ? attributionLine(t.license) : '⚠ no licence sidecar — add a .json next to the file');
  }

  log.step('Sound effects');
  const sfx = sfxLibrary();
  if (!sfx.length) log.dim('empty');
  for (const t of sfx) log.info(`${path.basename(t.file)}${t.license ? '' : '  ⚠ no licence sidecar'}`);

  log.step('Free sources');
  console.log(printSourceGuide('music'));
  console.log();
  console.log(printSourceGuide('sfx'));
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
