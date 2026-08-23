import { EMOTIONS, SHOTS } from '../core/types.ts';

/**
 * Gemini responseSchema (OpenAPI subset) mirroring EpisodeSchema in core/types.
 * Kept hand-written because Gemini's dialect has no `default` and needs
 * every field listed in `required` to be reliably populated.
 */
const line = {
  type: 'OBJECT',
  properties: {
    speaker: { type: 'STRING', description: 'A character id from the cast, or "narrator".' },
    text: { type: 'STRING', description: 'The spoken line. No parentheticals, no stage directions.' },
    emotion: { type: 'STRING', enum: [...EMOTIONS] },
    sfxBefore: { type: 'STRING', description: 'Short sound effect cue before the line, or empty string.' },
    holdAfter: { type: 'NUMBER', description: 'Seconds of silence after the line, 0 to 4. Use for comic timing.' },
  },
  required: ['speaker', 'text', 'emotion', 'sfxBefore', 'holdAfter'],
  propertyOrdering: ['speaker', 'text', 'emotion', 'sfxBefore', 'holdAfter'],
};

const scene = {
  type: 'OBJECT',
  properties: {
    id: { type: 'STRING', description: 'Stable slug, e.g. "a1s3".' },
    act: { type: 'INTEGER' },
    heading: { type: 'STRING', description: 'Screenplay slugline, e.g. "INT. LIGHTHOUSE KITCHEN - NIGHT".' },
    background: {
      type: 'STRING',
      description:
        'A single vivid sentence describing the background plate only — location, props, light, weather. No characters in it.',
    },
    staging: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Character ids present, left to right.' },
    shot: { type: 'STRING', enum: [...SHOTS] },
    motion: {
      type: 'STRING',
      enum: ['puppet', 'veo'],
      description:
        'Use "puppet" for any scene with dialogue. Use "veo" ONLY for a wordless establishing shot, montage or action beat with no spoken lines.',
    },
    veoPrompt: {
      type: 'STRING',
      description: 'When motion is "veo", a vivid one-paragraph video prompt describing camera move, subject motion and light. Otherwise an empty string.',
    },
    camera: { type: 'STRING', enum: ['static', 'push-in', 'pull-out', 'pan-left', 'pan-right'] },
    timeOfDay: { type: 'STRING', enum: ['dawn', 'day', 'dusk', 'night'] },
    purpose: { type: 'STRING', description: 'What this scene accomplishes for the story, in one clause.' },
    lines: { type: 'ARRAY', items: line, description: 'Empty only for a wordless Veo scene.' },
    wordlessSeconds: { type: 'NUMBER', description: 'For a wordless scene, how many seconds to hold it. 0 when the scene has dialogue.' },
    transitionOut: { type: 'STRING', enum: ['cut', 'fade', 'wipe', 'irisClose'] },
  },
  required: ['id', 'act', 'heading', 'background', 'staging', 'shot', 'motion', 'veoPrompt', 'camera', 'timeOfDay', 'purpose', 'lines', 'wordlessSeconds', 'transitionOut'],
  propertyOrdering: ['id', 'act', 'heading', 'background', 'staging', 'shot', 'motion', 'veoPrompt', 'camera', 'timeOfDay', 'purpose', 'lines', 'wordlessSeconds', 'transitionOut'],
};

export const EPISODE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    episodeNumber: { type: 'INTEGER' },
    title: { type: 'STRING', description: 'Episode title. Not clickbait, no ALL CAPS, no emoji.' },
    logline: { type: 'STRING' },
    premise: { type: 'STRING', description: 'Two or three sentences of plot.' },
    themeStatement: { type: 'STRING', description: 'The idea the episode argues, in one sentence.' },
    emotionalBeat: { type: 'STRING', description: 'The specific emotional turn and who it happens to.' },
    scenes: { type: 'ARRAY', items: scene, minItems: 3 },
  },
  required: ['episodeNumber', 'title', 'logline', 'premise', 'themeStatement', 'emotionalBeat', 'scenes'],
  propertyOrdering: ['episodeNumber', 'title', 'logline', 'premise', 'themeStatement', 'emotionalBeat', 'scenes'],
};

export const OUTLINE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    logline: { type: 'STRING' },
    premise: { type: 'STRING' },
    themeStatement: { type: 'STRING' },
    emotionalBeat: { type: 'STRING' },
    beats: {
      type: 'ARRAY',
      minItems: 6,
      items: {
        type: 'OBJECT',
        properties: {
          act: { type: 'INTEGER' },
          sceneId: { type: 'STRING' },
          heading: { type: 'STRING' },
          purpose: { type: 'STRING' },
          summary: { type: 'STRING' },
          staging: { type: 'ARRAY', items: { type: 'STRING' } },
          approxSeconds: { type: 'NUMBER' },
        },
        required: ['act', 'sceneId', 'heading', 'purpose', 'summary', 'staging', 'approxSeconds'],
        propertyOrdering: ['act', 'sceneId', 'heading', 'purpose', 'summary', 'staging', 'approxSeconds'],
      },
    },
  },
  required: ['title', 'logline', 'premise', 'themeStatement', 'emotionalBeat', 'beats'],
  propertyOrdering: ['title', 'logline', 'premise', 'themeStatement', 'emotionalBeat', 'beats'],
};

export interface Beat {
  act: number;
  sceneId: string;
  heading: string;
  purpose: string;
  summary: string;
  staging: string[];
  approxSeconds: number;
}

export interface Outline {
  title: string;
  logline: string;
  premise: string;
  themeStatement: string;
  emotionalBeat: string;
  beats: Beat[];
}

export const METADATA_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING', description: 'YouTube title, under 70 characters, no clickbait, no ALL CAPS.' },
    description: { type: 'STRING', description: 'Two to four paragraphs. First line works as a standalone hook.' },
    tags: { type: 'ARRAY', items: { type: 'STRING' }, minItems: 8, maxItems: 20 },
    thumbnailPrompt: { type: 'STRING', description: 'Image prompt for a thumbnail: one character, one clear emotion, huge readable shape.' },
    thumbnailText: { type: 'STRING', description: 'At most three words to overlay on the thumbnail.' },
  },
  required: ['title', 'description', 'tags', 'thumbnailPrompt', 'thumbnailText'],
  propertyOrdering: ['title', 'description', 'tags', 'thumbnailPrompt', 'thumbnailText'],
};
