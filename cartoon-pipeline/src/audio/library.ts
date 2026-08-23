import fs from 'node:fs';
import path from 'node:path';
import { ASSETS, exists, ensureDir } from '../core/paths.ts';
import { log } from '../core/log.ts';
import { printSourceGuide } from './sources.ts';

/*
 * Local audio library. Every track carries a sidecar .json stating where it
 * came from and under what licence, so the publish step can generate the
 * attribution block automatically instead of you remembering to.
 *
 *   assets/music/harbour-morning.mp3
 *   assets/music/harbour-morning.json  <- { title, author, source, license, url }
 */

export interface TrackLicense {
  title: string;
  author: string;
  source: string;
  license: string;
  url: string;
  /** Free-form mood tags used to pick a bed that fits the episode. */
  moods?: string[];
  /** Exact credit line to paste in the description. Generated if absent. */
  attribution?: string;
}

export interface Track {
  file: string;
  license: TrackLicense | null;
}

const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac']);

function scan(dir: string): Track[] {
  if (!exists(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => AUDIO_EXT.has(path.extname(f).toLowerCase()))
    .map((f) => {
      const file = path.join(dir, f);
      const sidecar = file.replace(/\.[^.]+$/, '.json');
      return {
        file,
        license: exists(sidecar) ? (JSON.parse(fs.readFileSync(sidecar, 'utf8')) as TrackLicense) : null,
      };
    });
}

export const musicLibrary = () => scan(path.join(ASSETS, 'music'));
export const sfxLibrary = () => scan(path.join(ASSETS, 'sfx'));

/** Credit line for the description. CC BY needs the full four-part form. */
export function attributionLine(license: TrackLicense): string {
  if (license.attribution) return license.attribution;
  return `"${license.title}" by ${license.author} — ${license.source} — ${license.license}${license.url ? ` — ${license.url}` : ''}`;
}

/**
 * Pick a music bed. Prefers a track whose mood tags overlap the episode's
 * tone words; falls back to the first track it can find.
 */
export function pickMusicBed(moodHints: string[]): Track | null {
  const library = musicLibrary();
  if (!library.length) {
    log.warn('No music in assets/music — rendering without a score.');
    log.dim('Free, monetization-safe sources:\n' + printSourceGuide('music'));
    return null;
  }
  const hints = moodHints.map((h) => h.toLowerCase());
  let best: Track | null = null;
  let bestScore = -1;
  for (const track of library) {
    const moods = (track.license?.moods ?? []).map((m) => m.toLowerCase());
    const score = moods.filter((m) => hints.some((h) => h.includes(m) || m.includes(h))).length;
    if (score > bestScore) { bestScore = score; best = track; }
  }
  if (best && !best.license) {
    log.warn(`${path.basename(best.file)} has no .json licence sidecar — add one or you cannot prove the track is cleared.`);
  }
  return best;
}

/** Resolve a script SFX cue like "door slams" to a file in assets/sfx. */
export function matchSfx(cue: string): Track | null {
  const library = sfxLibrary();
  if (!library.length) return null;
  const words = cue.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  let best: Track | null = null;
  let bestScore = 0;
  for (const track of library) {
    const haystack = `${path.basename(track.file).toLowerCase()} ${(track.license?.moods ?? []).join(' ').toLowerCase()}`;
    const score = words.filter((w) => haystack.includes(w)).length;
    if (score > bestScore) { bestScore = score; best = track; }
  }
  return bestScore > 0 ? best : null;
}

/** Collect every credit the episode owes, deduplicated. */
export function collectAttributions(tracks: (Track | null)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tracks) {
    if (!t?.license) continue;
    const line = attributionLine(t.license);
    if (!seen.has(line)) { seen.add(line); out.push(line); }
  }
  return out;
}

export function ensureLibraryDirs(): void {
  ensureDir(path.join(ASSETS, 'music'));
  ensureDir(path.join(ASSETS, 'sfx'));
}
