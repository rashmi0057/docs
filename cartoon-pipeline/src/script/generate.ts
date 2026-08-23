import { generateJson } from '../core/gemini.ts';
import { pool } from '../core/gemini.ts';
import { log, progress } from '../core/log.ts';
import { EpisodeSchema, SceneSchema, type Episode, type Scene, type ShowConfig } from '../core/types.ts';
import { EPISODE_RESPONSE_SCHEMA, OUTLINE_RESPONSE_SCHEMA, type Beat, type Outline } from './schema.ts';
import { readLedger } from './ledger.ts';

/*
 * A 22-minute script is ~3,200 spoken words. Asking for that in one call
 * gives you a synopsis with quotes in it: the model front-loads detail and
 * then rushes. So: outline first, then write each scene in its own call with
 * the outline as context and the previous scene's tail for continuity.
 */

function showBible(cfg: ShowConfig): string {
  return [
    `SERIES: ${cfg.series.title}`,
    `LOGLINE: ${cfg.series.logline}`,
    `TONE: ${cfg.series.tone}`,
    `AUDIENCE: ${cfg.series.audience}`,
    `RECURRING THEMES: ${cfg.series.themes.join(', ')}`,
    '',
    'CAST (use these exact ids as the `speaker` field):',
    ...cfg.characters.map((c) =>
      `- ${c.id} — ${c.name} (${c.pronouns}, ${c.age}), ${c.role}. ${c.personality} Looks like: ${c.description}`,
    ),
    '- narrator — unseen storybook narrator. Use sparingly, never to explain a joke.',
    '',
    `HARD BANS: ${cfg.series.bannedTopics.join('; ')}. Keep it advertiser-safe: no profanity, no slurs, no sexual content, no graphic injury, no real living people.`,
  ].join('\n');
}

const CRAFT_RULES = [
  'Write dialogue a performer can act. Characters speak around their feelings, they do not announce them.',
  'No line may state the theme out loud. The theme is what the events prove.',
  'Give each character a distinct rhythm: sentence length, vocabulary, and what they refuse to say.',
  'Jokes come from character, not from randomness. Set up early, pay off late.',
  'Every scene must change something: a decision, a relationship, or the audience\'s understanding.',
  'Vary line length hard — a four-word line after a long one is what makes it land.',
  'Use `holdAfter` for beats of silence after a punchline or a gut-punch. Silence is half the comedy.',
  'Never write stage directions inside `text`. The `text` field is spoken words only.',
].map((r) => `- ${r}`).join('\n');

export async function generateOutline(opts: {
  cfg: ShowConfig;
  episodeNumber: number;
  topic?: string;
}): Promise<Outline> {
  const { cfg, episodeNumber, topic } = opts;
  const prior = readLedger();
  const totalScenes = cfg.format.scenesPerAct.reduce((a, b) => a + b, 0);
  const bodySeconds = cfg.format.targetMinutes * 60 - cfg.format.creditsSeconds;

  const outline = await generateJson<Outline>({
    model: cfg.models.text,
    label: 'outline',
    temperature: 1.15,
    system: `You are the showrunner of an animated series. You write structure before you write words.\n\n${showBible(cfg)}`,
    prompt: [
      `Break the story for episode ${episodeNumber}.`,
      topic ? `The producer has asked for this: ${topic}` : 'Pick the story yourself. Surprise the audience.',
      '',
      `STRUCTURE: ${cfg.format.actCount} acts with ${cfg.format.scenesPerAct.join(', ')} scenes respectively — ${totalScenes} scenes total.`,
      `The first scene is a cold open of roughly ${cfg.format.coldOpenSeconds} seconds that hooks on character, not exposition.`,
      `approxSeconds across all beats must sum to about ${bodySeconds} seconds. Give the act-two scenes the most room.`,
      '',
      prior.length
        ? [
            'ALREADY PRODUCED — do not repeat these premises, emotional beats, or settings:',
            ...prior.map((p) => `${p.episodeNumber}. "${p.title}" — ${p.premise} (beat: ${p.emotionalBeat})`),
            '',
            'This episode must be recognisably the same show and unmistakably a different story.',
            'At least one setting must be new to the series.',
          ].join('\n')
        : 'This is the pilot. Establish the world through action, never through a tour.',
      '',
      'REQUIREMENTS:',
      '- Act one ends when the protagonist commits to something they cannot walk back.',
      '- Act two ends at the lowest point, caused by a flaw the character showed in act one.',
      '- Act three resolves through a choice, not through luck or an explanation.',
      '- `emotionalBeat` must name a specific person and a specific change in them.',
      '- sceneId is a short slug like "a1s1", "a2s3".',
    ].join('\n'),
    schema: OUTLINE_RESPONSE_SCHEMA,
  });

  log.ok(`Outline: "${outline.title}" — ${outline.beats.length} beats`);
  return outline;
}

const SCENE_RESPONSE_SCHEMA = {
  ...EPISODE_RESPONSE_SCHEMA.properties.scenes.items,
};

async function writeScene(opts: {
  cfg: ShowConfig;
  outline: Outline;
  beat: Beat;
  index: number;
  previousTail: string;
}): Promise<Scene> {
  const { cfg, outline, beat, index, previousTail } = opts;
  const targetWords = Math.round((beat.approxSeconds / 60) * cfg.format.wordsPerMinuteSpoken);

  const raw = await generateJson<Scene>({
    model: cfg.models.text,
    label: `scene ${beat.sceneId}`,
    temperature: 1.05,
    system: `You are a comedy dramatist writing a single scene of an animated episode.\n\n${showBible(cfg)}\n\nCRAFT RULES:\n${CRAFT_RULES}`,
    prompt: [
      `EPISODE: "${outline.title}" — ${outline.premise}`,
      `THEME (never say it aloud): ${outline.themeStatement}`,
      `EMOTIONAL BEAT OF THE EPISODE: ${outline.emotionalBeat}`,
      '',
      'FULL OUTLINE (for context — write only the scene marked ►):',
      ...outline.beats.map((b, i) => `${i === index ? '►' : ' '} ${b.sceneId} [act ${b.act}] ${b.heading} — ${b.summary}`),
      '',
      `NOW WRITE: ${beat.sceneId} — ${beat.heading}`,
      `Purpose: ${beat.purpose}`,
      `What happens: ${beat.summary}`,
      `On screen: ${beat.staging.join(', ') || 'choose from the cast'}`,
      `Length: about ${beat.approxSeconds} seconds of screen time, roughly ${targetWords} spoken words. Write enough dialogue to actually fill it.`,
      '',
      previousTail
        ? `THE PREVIOUS SCENE ENDED ON:\n${previousTail}\nOpen this scene somewhere the audience does not expect after that — do not recap it.`
        : 'This is the cold open. Start in the middle of something already going wrong.',
      '',
      'Set `background` to a description of the empty location only — no characters in it, since characters are composited on top.',
      'Set `motion` to "puppet" for anything with dialogue. Only use "veo" for a short wordless establishing shot, montage or action beat, and then set `veoPrompt`; otherwise set veoPrompt to "".',
      `Use ids exactly: ${cfg.characters.map((c) => c.id).join(', ')}, narrator.`,
      'Set sfxBefore to "" when there is no sound cue.',
    ].join('\n'),
    schema: SCENE_RESPONSE_SCHEMA,
  });

  // Normalise before zod: the model returns "" for absent sfx, and can
  // hallucinate a speaker id that is not in the cast.
  const validIds = new Set([...cfg.characters.map((c) => c.id), 'narrator']);
  const fallback = beat.staging.find((s) => validIds.has(s)) ?? cfg.characters[0]!.id;

  // A Veo scene with dialogue would have unsynced mouths, so force it back
  // to a puppet scene whenever the model gives it lines anyway.
  const hasDialogue = (raw.lines ?? []).some((l) => String(l.text ?? '').trim().length > 0);
  const motion = raw.motion === 'veo' && !hasDialogue ? 'veo' : 'puppet';

  const cleaned = {
    ...raw,
    id: raw.id || beat.sceneId,
    act: raw.act ?? beat.act,
    motion,
    veoPrompt: motion === 'veo' && raw.veoPrompt?.trim() ? raw.veoPrompt.trim() : null,
    lines: (raw.lines ?? []).map((l) => ({
      ...l,
      speaker: validIds.has(l.speaker) ? l.speaker : fallback,
      sfxBefore: l.sfxBefore && l.sfxBefore.trim() ? l.sfxBefore.trim() : null,
      text: String(l.text ?? '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim(),
      holdAfter: Math.min(4, Math.max(0, Number(l.holdAfter) || 0)),
    })).filter((l) => l.text.length > 0),
    wordlessSeconds: motion === 'veo' ? Math.min(60, Math.max(4, Number(raw.wordlessSeconds) || beat.approxSeconds)) : 0,
    staging: (raw.staging ?? beat.staging).filter((s) => validIds.has(s) && s !== 'narrator'),
  };

  if (cleaned.motion === 'puppet' && cleaned.lines.length === 0) {
    throw new Error(`Scene ${beat.sceneId} came back with no usable dialogue.`);
  }

  const parsed = SceneSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new Error(`Scene ${beat.sceneId} failed validation: ${JSON.stringify(parsed.error.issues.slice(0, 4))}`);
  }
  return parsed.data;
}

export async function generateEpisode(opts: {
  cfg: ShowConfig;
  episodeNumber: number;
  topic?: string;
  concurrency?: number;
}): Promise<Episode> {
  const { cfg, episodeNumber, topic } = opts;

  log.step(`Breaking story for episode ${episodeNumber}`);
  const outline = await generateOutline({ cfg, episodeNumber, topic });

  log.step(`Writing ${outline.beats.length} scenes`);
  const bar = progress('scenes', outline.beats.length);

  /*
   * Scenes are written in sequential chunks rather than fully in parallel:
   * each scene needs the tail of the one before it to avoid seams. Chunking
   * keeps some parallelism without losing continuity entirely.
   */
  const chunkSize = Math.max(1, opts.concurrency ?? 3);
  const scenes: Scene[] = [];
  let previousTail = '';

  for (let start = 0; start < outline.beats.length; start += chunkSize) {
    const chunk = outline.beats.slice(start, start + chunkSize);
    const tailForChunk = previousTail;
    const written = await pool(chunk, chunk.length, async (beat, i) => {
      const scene = await writeScene({
        cfg,
        outline,
        beat,
        index: start + i,
        // Only the first scene of a chunk sees real continuity text; the
        // rest lean on the outline. Keeps seams at chunk boundaries only.
        previousTail: i === 0 ? tailForChunk : '',
      });
      bar.tick(beat.heading);
      return scene;
    });
    scenes.push(...written);
    const last = written.at(-1);
    previousTail = last
      ? last.lines.slice(-3).map((l) => `${l.speaker}: ${l.text}`).join('\n')
      : '';
  }

  const episode: Episode = {
    episodeNumber,
    title: outline.title,
    logline: outline.logline,
    premise: outline.premise,
    themeStatement: outline.themeStatement,
    emotionalBeat: outline.emotionalBeat,
    scenes,
  };

  const parsed = EpisodeSchema.safeParse(episode);
  if (!parsed.success) {
    throw new Error(`Episode failed validation: ${JSON.stringify(parsed.error.issues.slice(0, 5))}`);
  }

  const words = scenes.flatMap((s) => s.lines).reduce((n, l) => n + l.text.split(/\s+/).length, 0);
  log.ok(`${scenes.length} scenes, ${words} spoken words (~${(words / cfg.format.wordsPerMinuteSpoken).toFixed(1)} min of dialogue)`);
  return parsed.data;
}
