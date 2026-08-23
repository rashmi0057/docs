import { CONFIG_FILE, readJson } from './paths.ts';
import { ShowConfigSchema, type ShowConfig, type Character } from './types.ts';
import { fail } from './log.ts';

let cached: ShowConfig | null = null;

export function loadConfig(): ShowConfig {
  if (cached) return cached;
  const parsed = ShowConfigSchema.safeParse(readJson(CONFIG_FILE));
  if (!parsed.success) {
    fail(`config/show.config.json is invalid:\n${JSON.stringify(parsed.error.issues, null, 2)}`);
  }
  cached = parsed.data;

  // Env overrides let you A/B a model without editing the show bible.
  const { GEMINI_TEXT_MODEL, GEMINI_IMAGE_MODEL, GEMINI_TTS_MODEL } = process.env;
  if (GEMINI_TEXT_MODEL) cached.models.text = GEMINI_TEXT_MODEL;
  if (GEMINI_IMAGE_MODEL) cached.models.image = GEMINI_IMAGE_MODEL;
  if (GEMINI_TTS_MODEL) cached.models.tts = GEMINI_TTS_MODEL;

  return cached;
}

export function characterById(id: string): Character | undefined {
  return loadConfig().characters.find((c) => c.id === id);
}

/** Narrator is not in the cast list but still needs a voice. */
export const NARRATOR: Character = {
  id: 'narrator',
  name: 'Narrator',
  role: 'recurring',
  pronouns: 'they/them',
  age: 'adult',
  description: 'Unseen storybook narrator.',
  voice: { provider: 'gemini', name: 'Enceladus', styleDirection: 'warm, measured storybook narration' },
  personality: '',
};

export function speakerVoice(speakerId: string): Character {
  return characterById(speakerId) ?? NARRATOR;
}
