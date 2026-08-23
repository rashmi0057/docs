/*
 * Free, monetization-safe audio sources.
 *
 * This matters more than it looks. A Content ID claim on your music bed
 * redirects 100% of the revenue to the claimant, so "free to download" is
 * not the bar — "free to use in a monetized YouTube video" is. Sources are
 * ranked by how safe they are for that specific use.
 */

export interface AudioSource {
  id: string;
  name: string;
  url: string;
  license: string;
  /** Must the video description credit the author to stay compliant? */
  attributionRequired: boolean;
  /** Is this source known to be free of Content ID claims on YouTube? */
  contentIdSafe: 'yes' | 'mostly' | 'check-per-track';
  kinds: ('music' | 'sfx')[];
  api: string | null;
  notes: string;
}

export const FREE_AUDIO_SOURCES: AudioSource[] = [
  {
    id: 'youtube-audio-library',
    name: 'YouTube Audio Library',
    url: 'https://studio.youtube.com/channel/UC/music',
    license: 'YouTube Audio Library licence (some tracks require attribution)',
    attributionRequired: false,
    contentIdSafe: 'yes',
    kinds: ['music', 'sfx'],
    api: null,
    notes:
      'The safest option by a distance: first-party, and tracks marked "no attribution required" will never be claimed. ' +
      'Download from YouTube Studio and drop the files in assets/music or assets/sfx.',
  },
  {
    id: 'incompetech',
    name: 'Incompetech (Kevin MacLeod)',
    url: 'https://incompetech.com/music/royalty-free/music.html',
    license: 'CC BY 4.0 (or a paid no-attribution licence)',
    attributionRequired: true,
    contentIdSafe: 'mostly',
    kinds: ['music'],
    api: null,
    notes:
      'Enormous, genuinely good, and free with credit. You MUST put the exact attribution line in the description ' +
      'or you can get a claim. This pipeline writes those lines for you into metadata.json.',
  },
  {
    id: 'pixabay',
    name: 'Pixabay Music & Sound Effects',
    url: 'https://pixabay.com/music/',
    license: 'Pixabay Content Licence (no attribution required)',
    attributionRequired: false,
    contentIdSafe: 'mostly',
    kinds: ['music', 'sfx'],
    api: null,
    notes: 'No attribution needed and commercial use allowed. There is no official public audio API — download manually.',
  },
  {
    id: 'freesound',
    name: 'Freesound',
    url: 'https://freesound.org/',
    license: 'Mixed: CC0, CC BY, CC BY-NC (avoid NC)',
    attributionRequired: true,
    contentIdSafe: 'check-per-track',
    kinds: ['sfx'],
    api: 'https://freesound.org/docs/api/',
    notes:
      'Best SFX library on the internet and it has a real API with a free key. Filter to CC0 to avoid attribution ' +
      'bookkeeping entirely — this pipeline does that by default.',
  },
  {
    id: 'fma',
    name: 'Free Music Archive',
    url: 'https://freemusicarchive.org/',
    license: 'Mixed Creative Commons — check each track',
    attributionRequired: true,
    contentIdSafe: 'check-per-track',
    kinds: ['music'],
    api: null,
    notes: 'Great curation, but licences vary per track. Verify each one is CC BY or CC0 and allows commercial use.',
  },
  {
    id: 'openverse',
    name: 'Openverse Audio',
    url: 'https://openverse.org/search/audio',
    license: 'CC0 / CC BY (filterable)',
    attributionRequired: true,
    contentIdSafe: 'check-per-track',
    kinds: ['music', 'sfx'],
    api: 'https://api.openverse.org/v1/',
    notes: 'WordPress-run CC search across many providers. Has a free public API with an optional key.',
  },
];

export function sourcesFor(kind: 'music' | 'sfx'): AudioSource[] {
  return FREE_AUDIO_SOURCES.filter((s) => s.kinds.includes(kind));
}

export function printSourceGuide(kind: 'music' | 'sfx'): string {
  return sourcesFor(kind)
    .map((s) => [
      `  ${s.name}`,
      `    ${s.url}`,
      `    licence: ${s.license}`,
      `    Content ID safe: ${s.contentIdSafe}${s.attributionRequired ? ' · attribution required' : ' · no attribution required'}`,
      `    ${s.notes}`,
    ].join('\n'))
    .join('\n\n');
}
