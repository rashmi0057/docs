import { z } from 'zod';

/* ------------------------------------------------------------------ *
 * Show configuration (config/show.config.json)
 * ------------------------------------------------------------------ */

export const VoiceSchema = z.object({
  provider: z.enum(['gemini', 'edge', 'piper']).default('gemini'),
  /** Gemini prebuilt voice name, edge-tts short name, or piper model name. */
  name: z.string(),
  /** Free-text performance note fed to the TTS model as style direction. */
  styleDirection: z.string().default(''),
});

export const CharacterSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(['lead', 'recurring', 'guest']).default('recurring'),
  pronouns: z.string().default('they/them'),
  age: z.string().default('adult'),
  description: z.string(),
  voice: VoiceSchema,
  personality: z.string().default(''),
});

export const ShowConfigSchema = z.object({
  series: z.object({
    id: z.string(),
    title: z.string(),
    logline: z.string(),
    audience: z.string(),
    tone: z.string(),
    languageCode: z.string().default('en-US'),
    themes: z.array(z.string()).default([]),
    bannedTopics: z.array(z.string()).default([]),
  }),
  format: z.object({
    width: z.number().int(),
    height: z.number().int(),
    fps: z.number().int(),
    targetMinutes: z.number(),
    actCount: z.number().int(),
    scenesPerAct: z.array(z.number().int()),
    wordsPerMinuteSpoken: z.number().default(145),
    coldOpenSeconds: z.number().default(30),
    creditsSeconds: z.number().default(12),
  }),
  artStyle: z.object({
    prompt: z.string(),
    negative: z.string().default(''),
    backgroundAspect: z.string().default('16:9'),
  }),
  characters: z.array(CharacterSchema).min(1),
  models: z.object({
    text: z.string(),
    image: z.string(),
    tts: z.string(),
  }),
  /**
   * Higgsfield (higgsfield.ai) — optional. Application ids are configuration
   * rather than constants because Higgsfield adds and renames models often;
   * copy the id you want from https://docs.higgsfield.ai/docs.
   */
  higgsfield: z.object({
    /** e.g. a text-to-video or image-to-video application id. */
    videoApplication: z.string().default(''),
    /** e.g. "bytedance/seedream/v4/text-to-image" */
    imageApplication: z.string().default(''),
    /** Merged into every request — resolution, duration, model-specific fields. */
    arguments: z.record(z.string(), z.unknown()).default({}),
  }).default({ videoApplication: '', imageApplication: '', arguments: {} }),
  captions: z.object({
    enabled: z.boolean().default(true),
    style: z.enum(['karaoke', 'block', 'off']).default('karaoke'),
    maxWordsPerCue: z.number().int().default(4),
  }),
  music: z.object({
    duckDb: z.number().default(-14),
    bedVolumeDb: z.number().default(-22),
  }),
  monetization: z.object({
    requireHumanReview: z.boolean().default(true),
    maxTitleSimilarity: z.number().default(0.55),
    maxPremiseSimilarity: z.number().default(0.6),
    minOriginalNarrativeScore: z.number().default(7),
  }),
});

export type ShowConfig = z.infer<typeof ShowConfigSchema>;
export type Character = z.infer<typeof CharacterSchema>;

/* ------------------------------------------------------------------ *
 * Episode script — the contract Gemini must fill
 * ------------------------------------------------------------------ */

export const EMOTIONS = [
  'neutral', 'happy', 'sad', 'angry', 'surprised', 'worried', 'smug', 'thinking',
] as const;
export type Emotion = (typeof EMOTIONS)[number];

export const SHOTS = ['wide', 'mid', 'close', 'two-shot', 'insert'] as const;
export type ShotSize = (typeof SHOTS)[number];

export const LineSchema = z.object({
  /** Character id, or "narrator". */
  speaker: z.string(),
  text: z.string(),
  emotion: z.enum(EMOTIONS).default('neutral'),
  /** Optional non-verbal beat played *before* the line, e.g. "door slams". */
  sfxBefore: z.string().nullable().default(null),
  /** Beat of silence held after the line, in seconds. Comic timing lives here. */
  holdAfter: z.number().min(0).max(4).default(0.25),
});

export const SceneSchema = z.object({
  id: z.string(),
  act: z.number().int(),
  /** Slugline, e.g. "INT. LIGHTHOUSE KITCHEN - NIGHT". */
  heading: z.string(),
  /** Prompt-ready description of the background plate. */
  background: z.string(),
  /** Which characters are staged, left-to-right. */
  staging: z.array(z.string()),
  shot: z.enum(SHOTS).default('mid'),
  /**
   * How the scene is animated.
   *  - "puppet": rigged characters composited over a still plate. Consistent,
   *    cheap, lip-synced to the real dialogue. The default for dialogue.
   *  - "veo": an AI-generated live video clip from Veo 3. Gorgeous motion,
   *    but no character consistency and no control over lip-sync, so it is
   *    reserved for establishing shots, montages and wordless action.
   */
  motion: z.enum(['puppet', 'veo']).default('puppet'),
  /** Veo prompt for this scene. Only used when motion === "veo". */
  veoPrompt: z.string().nullable().default(null),
  /** Slow push-in / pull-out / pan applied to the plate for life. */
  camera: z.enum(['static', 'push-in', 'pull-out', 'pan-left', 'pan-right']).default('push-in'),
  timeOfDay: z.enum(['dawn', 'day', 'dusk', 'night']).default('day'),
  /** What this scene is *for*. Used by the originality gate. */
  purpose: z.string(),
  lines: z.array(LineSchema).default([]),
  /** For wordless (usually Veo) scenes: how long to hold, in seconds. */
  wordlessSeconds: z.number().min(0).max(60).default(0),
  transitionOut: z.enum(['cut', 'fade', 'wipe', 'irisClose']).default('cut'),
});

export const EpisodeSchema = z.object({
  episodeNumber: z.number().int(),
  title: z.string(),
  logline: z.string(),
  premise: z.string(),
  themeStatement: z.string(),
  /** The emotional turn. Checked for repetition across episodes. */
  emotionalBeat: z.string(),
  scenes: z.array(SceneSchema).min(3),
});

export type Line = z.infer<typeof LineSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type Episode = z.infer<typeof EpisodeSchema>;

/* ------------------------------------------------------------------ *
 * Downstream artifacts
 * ------------------------------------------------------------------ */

/** Rhubarb mouth shapes. A=closed, F=wide-open, X=rest. */
export const VISEMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X'] as const;
export type Viseme = (typeof VISEMES)[number];

export interface MouthCue {
  start: number;
  end: number;
  value: Viseme;
}

export interface WordStamp {
  word: string;
  start: number;
  end: number;
}

/** One rendered line of dialogue: audio on disk + timing metadata. */
export interface VoiceClip {
  sceneId: string;
  lineIndex: number;
  speaker: string;
  text: string;
  file: string;
  durationSec: number;
  mouthCues: MouthCue[];
  words: WordStamp[];
}

/** The frame-accurate plan handed to Remotion. */
export interface TimelineLine {
  speaker: string;
  text: string;
  emotion: Emotion;
  startFrame: number;
  durationInFrames: number;
  audioSrc: string;
  mouthCues: MouthCue[];
  words: WordStamp[];
}

export interface TimelineScene {
  id: string;
  heading: string;
  startFrame: number;
  durationInFrames: number;
  backgroundSrc: string;
  staging: string[];
  shot: ShotSize;
  motion: Scene['motion'];
  /** Path to the rendered Veo clip when motion === "veo". */
  videoSrc: string | null;
  camera: Scene['camera'];
  timeOfDay: Scene['timeOfDay'];
  transitionOut: Scene['transitionOut'];
  lines: TimelineLine[];
}

export interface RigAsset {
  characterId: string;
  /** Emotion -> body/head sprite path. */
  bodies: Record<string, string>;
  /** Viseme -> mouth sprite path. */
  mouths: Partial<Record<Viseme, string>>;
  /** Eyes open / closed for blinking. */
  eyesOpen: string;
  eyesClosed: string;
  /** Where the mouth and eyes sit on the body, as 0..1 fractions. */
  anchors: { mouth: { x: number; y: number; scale: number }; eyes: { x: number; y: number; scale: number } };
}

export interface Timeline {
  episodeNumber: number;
  title: string;
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  scenes: TimelineScene[];
  rigs: Record<string, RigAsset>;
  musicSrc: string | null;
  captions: ShowConfig['captions'];
}
