import fs from 'node:fs';
import path from 'node:path';
import { ASSETS, ensureDir, exists } from '../core/paths.ts';
import { log } from '../core/log.ts';
import type { TrackLicense } from './library.ts';

/*
 * Freesound SFX fetcher. Free API key from https://freesound.org/apiv2/apply/.
 * Restricted to CC0 so nothing we download creates an attribution obligation
 * or a Content ID risk. Without a key this is simply skipped.
 */

const API = 'https://freesound.org/apiv2';

interface FreesoundHit {
  id: number;
  name: string;
  license: string;
  username: string;
  duration: number;
  previews: { 'preview-hq-mp3': string };
}

export function freesoundKey(): string | null {
  return process.env.FREESOUND_API_KEY || null;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

/** Downloads one CC0 sound effect matching `query` into assets/sfx. */
export async function fetchSfx(query: string, maxSeconds = 6): Promise<string | null> {
  const key = freesoundKey();
  if (!key) return null;

  const dir = ensureDir(path.join(ASSETS, 'sfx'));
  const target = path.join(dir, `${slug(query)}.mp3`);
  if (exists(target)) return target;

  const url = new URL(`${API}/search/text/`);
  url.searchParams.set('query', query);
  url.searchParams.set('filter', `license:"Creative Commons 0" duration:[0.2 TO ${maxSeconds}]`);
  url.searchParams.set('fields', 'id,name,license,username,duration,previews');
  url.searchParams.set('sort', 'rating_desc');
  url.searchParams.set('page_size', '1');
  url.searchParams.set('token', key);

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`freesound ${res.status}`);
    const data = (await res.json()) as { results: FreesoundHit[] };
    const hit = data.results?.[0];
    if (!hit) return null;

    const audio = await fetch(hit.previews['preview-hq-mp3'], { signal: AbortSignal.timeout(60_000) });
    if (!audio.ok) throw new Error(`freesound download ${audio.status}`);
    fs.writeFileSync(target, Buffer.from(await audio.arrayBuffer()));

    const license: TrackLicense = {
      title: hit.name,
      author: hit.username,
      source: 'Freesound',
      license: 'CC0 1.0 (public domain)',
      url: `https://freesound.org/s/${hit.id}/`,
      moods: query.split(/\W+/).filter(Boolean),
      attribution: '',   // CC0 needs none
    };
    fs.writeFileSync(target.replace(/\.mp3$/, '.json'), JSON.stringify(license, null, 2));
    log.dim(`sfx: "${query}" → ${hit.name}`);
    return target;
  } catch (err) {
    log.warn(`Freesound lookup failed for "${query}": ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
