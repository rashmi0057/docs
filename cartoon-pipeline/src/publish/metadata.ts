import { generateJson } from '../core/gemini.ts';
import { log } from '../core/log.ts';
import { ep, writeJson } from '../core/paths.ts';
import { METADATA_RESPONSE_SCHEMA } from '../script/schema.ts';
import { collectAttributions, musicLibrary, sfxLibrary } from '../audio/library.ts';
import type { Episode, ShowConfig, Timeline } from '../core/types.ts';

export interface EpisodeMetadata {
  title: string;
  description: string;
  tags: string[];
  chapters: { time: string; label: string }[];
  thumbnailPrompt: string;
  thumbnailText: string;
  attributions: string[];
  categoryId: string;
  madeForKids: boolean;
}

function timecode(frames: number, fps: number): string {
  const total = Math.floor(frames / fps);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

/*
 * YouTube chapter rules, which are easy to break by accident:
 *   - the first chapter must be exactly 0:00
 *   - there must be at least three
 *   - each must run at least 10 seconds
 * Break any of them and chapters silently do not appear.
 */
function buildChapters(timeline: Timeline): { time: string; label: string }[] {
  const MIN_SECONDS = 10;
  const chapters: { time: string; label: string; frames: number }[] = [];

  for (const scene of timeline.scenes) {
    const label = scene.heading
      .replace(/^(INT\.|EXT\.)\s*/i, '')
      .replace(/\s*-\s*(DAY|NIGHT|DAWN|DUSK|CONTINUOUS|LATER)\s*$/i, '')
      .trim()
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());

    const previous = chapters.at(-1);
    if (previous && scene.startFrame - previous.frames < MIN_SECONDS * timeline.fps) continue;
    if (previous && previous.label === label) continue;
    chapters.push({ time: timecode(scene.startFrame, timeline.fps), label, frames: scene.startFrame });
  }

  if (chapters.length) chapters[0] = { ...chapters[0]!, time: '0:00', frames: 0 };
  return chapters.length >= 3
    ? chapters.map(({ time, label }) => ({ time, label }))
    : [];
}

export async function buildMetadata(
  episode: Episode,
  timeline: Timeline,
  cfg: ShowConfig,
  opts: { disclose?: boolean } = {},
): Promise<EpisodeMetadata> {
  log.step('Writing the listing');

  const generated = await generateJson<{
    title: string; description: string; tags: string[]; thumbnailPrompt: string; thumbnailText: string;
  }>({
    model: cfg.models.text,
    label: 'metadata',
    temperature: 0.8,
    system:
      'You write YouTube listings for an animated series. You are allergic to clickbait: no ALL CAPS, ' +
      'no "YOU WON\'T BELIEVE", no emoji spam, no fake urgency. You write the way a good streaming service ' +
      'writes episode blurbs — specific, confident, and honest about what the episode actually is.',
    prompt: [
      `SERIES: ${cfg.series.title} — ${cfg.series.logline}`,
      `TONE: ${cfg.series.tone}`,
      `EPISODE ${episode.episodeNumber}: ${episode.title}`,
      `Logline: ${episode.logline}`,
      `Premise: ${episode.premise}`,
      `Runtime: ${(timeline.durationInFrames / timeline.fps / 60).toFixed(0)} minutes`,
      `Cast in this episode: ${[...new Set(timeline.scenes.flatMap((s) => s.staging))].join(', ')}`,
      '',
      'Write the listing. The description should make someone who has never seen the show want to start here,',
      'without spoiling the ending. Do not include chapters or credits — those are appended automatically.',
      'Tags should mix broad discovery terms with specific ones about this episode.',
    ].join('\n'),
    schema: METADATA_RESPONSE_SCHEMA,
  });

  const chapters = buildChapters(timeline);
  const attributions = collectAttributions([...musicLibrary(), ...sfxLibrary()]);

  const sections = [generated.description.trim()];

  if (chapters.length) {
    sections.push(['Chapters', ...chapters.map((c) => `${c.time} ${c.label}`)].join('\n'));
  }
  if (attributions.length) {
    sections.push(['Music and sound', ...attributions].join('\n'));
  }
  if (opts.disclose) {
    sections.push(
      'This episode was produced with an AI-assisted animation pipeline: the script, voices and artwork are ' +
      'generated, then edited and assembled by hand before release.',
    );
  }

  const metadata: EpisodeMetadata = {
    title: generated.title.slice(0, 100),
    description: sections.join('\n\n').slice(0, 5000),
    tags: generated.tags.slice(0, 20),
    chapters,
    thumbnailPrompt: generated.thumbnailPrompt,
    thumbnailText: generated.thumbnailText,
    attributions,
    categoryId: '1',        // Film & Animation
    madeForKids: false,     // See the note in docs — this is a legal declaration.
  };

  writeJson(ep.metadata(episode.episodeNumber), metadata);
  log.ok(`"${metadata.title}" · ${chapters.length} chapters · ${metadata.tags.length} tags`);
  if (!chapters.length) log.warn('Not enough spaced-out scenes for chapters — YouTube needs 3+, each 10s or longer.');
  return metadata;
}
