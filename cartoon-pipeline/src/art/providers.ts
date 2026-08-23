import { generateImage } from '../core/gemini.ts';
import { log } from '../core/log.ts';
import { run as hfRun, extractMediaUrl, higgsfieldEnabled } from './higgsfield.ts';
import type { ShowConfig } from '../core/types.ts';

/*
 * Free image sources, in preference order.
 *
 *  1. gemini      — best quality and the only one that can *edit* a reference
 *                   image, which is what keeps characters on-model. Free tier
 *                   has a daily cap.
 *  2. higgsfield — Seedream/Nano-Banana and friends on one subscription.
 *                   Text-to-image only here, so backgrounds and thumbnails.
 *  3. pollinations— completely free, no API key, no cap. Text-to-image only,
 *                   so it is used for background plates when Gemini is out of
 *                   quota. Never used for character art.
 *
 * Character art always goes through Gemini regardless, because only Gemini
 * can *edit* a reference image, and that editing step is the entire
 * consistency mechanism.
 *
 * Set IMAGE_PROVIDER to force one path for a whole run.
 */

export type ImageProvider = 'gemini' | 'pollinations' | 'higgsfield';

export function preferredProvider(): ImageProvider {
  const p = (process.env.IMAGE_PROVIDER ?? 'gemini').toLowerCase();
  if (p === 'pollinations' || p === 'higgsfield') return p;
  return 'gemini';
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

/** Higgsfield text-to-image. Application id comes from the show bible. */
async function higgsfieldImage(opts: {
  prompt: string;
  cfg: ShowConfig;
  label?: string;
}): Promise<Buffer> {
  const application = process.env.HIGGSFIELD_IMAGE_APPLICATION || opts.cfg.higgsfield.imageApplication;
  if (!application) {
    throw new Error(
      'No Higgsfield image application configured. Pick one from https://docs.higgsfield.ai/docs ' +
      '(for example bytedance/seedream/v4/text-to-image) and set HIGGSFIELD_IMAGE_APPLICATION, ' +
      'or higgsfield.imageApplication in the show bible.',
    );
  }
  const result = await hfRun({
    application,
    arguments: {
      prompt: opts.prompt,
      aspect_ratio: opts.cfg.artStyle.backgroundAspect,
      ...opts.cfg.higgsfield.arguments,
    },
    label: opts.label ?? 'image',
  });
  const url = extractMediaUrl(result, 'image');
  if (!url) throw new Error('Higgsfield completed but returned no image URL.');
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Higgsfield image download ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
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
  cfg?: ShowConfig;
}): Promise<{ buffer: Buffer; provider: ImageProvider }> {
  const preferred = preferredProvider();

  if (preferred === 'higgsfield' && opts.cfg && higgsfieldEnabled()) {
    try {
      return { buffer: await higgsfieldImage({ prompt: opts.prompt, cfg: opts.cfg, label: opts.label }), provider: 'higgsfield' };
    } catch (err) {
      log.warn(`Higgsfield image failed (${err instanceof Error ? err.message.slice(0, 90) : ''}) — falling back.`);
    }
  }

  if (preferred === 'gemini' || preferred === 'higgsfield') {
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
