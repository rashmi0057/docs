import { generateImage } from '../core/gemini.ts';
import { log } from '../core/log.ts';

/*
 * Free image sources, in preference order.
 *
 *  1. gemini      — best quality and the only one that can *edit* a reference
 *                   image, which is what keeps characters on-model. Free tier
 *                   has a daily cap.
 *  2. pollinations— completely free, no API key, no cap. Text-to-image only,
 *                   so it is used for background plates when Gemini is out of
 *                   quota. Never used for character art.
 *
 * Set IMAGE_PROVIDER=pollinations to force the free path for a whole run.
 */

export type ImageProvider = 'gemini' | 'pollinations';

export function preferredProvider(): ImageProvider {
  const p = (process.env.IMAGE_PROVIDER ?? 'gemini').toLowerCase();
  return p === 'pollinations' ? 'pollinations' : 'gemini';
}

const QUOTA_ERROR = /429|RESOURCE_EXHAUSTED|quota/i;

/** Free, keyless text-to-image. Good enough for background plates. */
export async function pollinations(opts: {
  prompt: string;
  width: number;
  height: number;
  seed?: number;
  model?: string;
}): Promise<Buffer> {
  const url = new URL(`https://image.pollinations.ai/prompt/${encodeURIComponent(opts.prompt)}`);
  url.searchParams.set('width', String(opts.width));
  url.searchParams.set('height', String(opts.height));
  url.searchParams.set('nologo', 'true');
  url.searchParams.set('model', opts.model ?? 'flux');
  if (opts.seed !== undefined) url.searchParams.set('seed', String(opts.seed));

  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`pollinations ${res.status}: ${await res.text().then((t) => t.slice(0, 200))}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('pollinations returned an empty image');
  return buf;
}

/**
 * Generate a background plate, falling back to the free provider when the
 * Gemini image quota runs out mid-episode. A 22-minute episode needs ~14
 * plates; hitting a daily cap halfway through should not kill the run.
 */
export async function generatePlate(opts: {
  model: string;
  prompt: string;
  width: number;
  height: number;
  seed?: number;
  label?: string;
}): Promise<{ buffer: Buffer; provider: ImageProvider }> {
  if (preferredProvider() === 'gemini') {
    try {
      const buffer = await generateImage({ model: opts.model, prompt: opts.prompt, label: opts.label });
      return { buffer, provider: 'gemini' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!QUOTA_ERROR.test(msg)) throw err;
      log.warn(`Gemini image quota reached — falling back to Pollinations for "${opts.label ?? 'plate'}"`);
    }
  }
  const buffer = await pollinations(opts);
  return { buffer, provider: 'pollinations' };
}
