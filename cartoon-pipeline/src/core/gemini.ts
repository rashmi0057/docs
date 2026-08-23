import { GoogleGenAI } from '@google/genai';
import { requireEnv } from './env.ts';
import { log } from './log.ts';

let client: GoogleGenAI | null = null;

export function gemini(): GoogleGenAI {
  if (!client) {
    const apiKey = requireEnv('GEMINI_API_KEY', 'Get one at https://aistudio.google.com/apikey and put it in .env');
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

/* ------------------------------------------------------------------ *
 * Retry — free/Pro tiers rate-limit hard on image and TTS calls.
 * ------------------------------------------------------------------ */

const RETRYABLE = /429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE|fetch failed|ECONNRESET/i;

export async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 5): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!RETRYABLE.test(msg) || i === attempts - 1) throw err;
      const waitMs = Math.round(2000 * 2 ** i + Math.random() * 1000);
      log.warn(`${label} failed (${msg.slice(0, 90)}) — retrying in ${Math.round(waitMs / 1000)}s`);
      await sleep(waitMs);
    }
  }
  throw lastErr;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Run async jobs with bounded concurrency, preserving input order. */
export async function pool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await worker(items[i]!, i);
    }
  });
  await Promise.all(runners);
  return results;
}

/* ------------------------------------------------------------------ *
 * Text with enforced JSON schema
 * ------------------------------------------------------------------ */

export async function generateJson<T>(opts: {
  model: string;
  system?: string;
  prompt: string;
  schema: object;
  temperature?: number;
  label?: string;
}): Promise<T> {
  const res = await withRetry(opts.label ?? 'generateJson', () =>
    gemini().models.generateContent({
      model: opts.model,
      contents: opts.prompt,
      config: {
        ...(opts.system ? { systemInstruction: opts.system } : {}),
        temperature: opts.temperature ?? 1.0,
        responseMimeType: 'application/json',
        responseSchema: opts.schema,
      },
    }),
  );

  const text = res.text;
  if (!text) throw new Error('Gemini returned no text. Check safety blocks or quota.');
  try {
    return JSON.parse(text) as T;
  } catch {
    // Occasionally the model fences the JSON despite the mime type.
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error(`Gemini returned non-JSON:\n${text.slice(0, 500)}`);
    return JSON.parse(m[0]) as T;
  }
}

export async function generateText(opts: {
  model: string;
  system?: string;
  prompt: string;
  temperature?: number;
}): Promise<string> {
  const res = await withRetry('generateText', () =>
    gemini().models.generateContent({
      model: opts.model,
      contents: opts.prompt,
      config: {
        ...(opts.system ? { systemInstruction: opts.system } : {}),
        temperature: opts.temperature ?? 0.9,
      },
    }),
  );
  return res.text ?? '';
}

/* ------------------------------------------------------------------ *
 * Images — generate, or edit an existing image for consistency
 * ------------------------------------------------------------------ */

export interface ImageInput { mimeType: string; base64: string }

/** Returns raw PNG/JPEG bytes. Pass `refs` to edit/extend existing art. */
export async function generateImage(opts: {
  model: string;
  prompt: string;
  refs?: ImageInput[];
  label?: string;
}): Promise<Buffer> {
  const parts: object[] = [];
  for (const r of opts.refs ?? []) {
    parts.push({ inlineData: { mimeType: r.mimeType, data: r.base64 } });
  }
  parts.push({ text: opts.prompt });

  const res = await withRetry(opts.label ?? 'generateImage', () =>
    gemini().models.generateContent({
      model: opts.model,
      contents: [{ role: 'user', parts }],
      config: { responseModalities: ['IMAGE'] },
    }),
  );

  for (const part of res.candidates?.[0]?.content?.parts ?? []) {
    const data = part.inlineData?.data;
    if (data) return Buffer.from(data, 'base64');
  }
  const reason = res.candidates?.[0]?.finishReason ?? 'unknown';
  throw new Error(`No image returned (finishReason: ${reason}). Prompt may have been blocked.`);
}

/* ------------------------------------------------------------------ *
 * TTS — returns raw PCM; caller wraps it in a WAV container
 * ------------------------------------------------------------------ */

export const TTS_SAMPLE_RATE = 24_000;

export async function generateSpeech(opts: {
  model: string;
  text: string;
  voiceName: string;
  /** Performance direction, prepended as a natural-language instruction. */
  direction?: string;
  label?: string;
}): Promise<Buffer> {
  const prompt = opts.direction
    ? `${opts.direction}. Say exactly this and nothing else:\n${opts.text}`
    : `Say exactly this and nothing else:\n${opts.text}`;

  const res = await withRetry(opts.label ?? 'generateSpeech', () =>
    gemini().models.generateContent({
      model: opts.model,
      contents: prompt,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voiceName } },
        },
      },
    }),
  );

  const data = res.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!data) throw new Error(`No audio returned for "${opts.text.slice(0, 50)}…"`);
  return Buffer.from(data, 'base64');
}

/** Gemini prebuilt TTS voices, for reference when casting characters. */
export const GEMINI_VOICES = [
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede',
  'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba',
  'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi',
  'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat',
] as const;
