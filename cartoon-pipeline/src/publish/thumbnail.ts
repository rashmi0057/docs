import sharp from 'sharp';
import fs from 'node:fs';
import { log } from '../core/log.ts';
import { ep, exists } from '../core/paths.ts';
import { generatePlate } from '../art/providers.ts';
import type { ShowConfig } from '../core/types.ts';
import type { EpisodeMetadata } from './metadata.ts';

/*
 * Thumbnails are rendered at 1280x720 and kept under 2 MB, which is
 * YouTube's hard limit. The text is drawn as SVG rather than baked into the
 * generated image because image models cannot spell reliably.
 */

const W = 1280;
const H = 720;

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
}

function textOverlay(text: string): Buffer {
  const words = text.trim().split(/\s+/).slice(0, 3);
  if (!words.length) return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');

  const size = words.length <= 1 ? 190 : words.length === 2 ? 150 : 120;
  const lineHeight = size * 1.02;
  const startY = H - 70 - (words.length - 1) * lineHeight;

  const lines = words
    .map((w, i) => {
      const y = startY + i * lineHeight;
      return `<text x="60" y="${y}" class="t">${escapeXml(w.toUpperCase())}</text>`;
    })
    .join('');

  return Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="45%" stop-color="rgba(0,0,0,0)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.72)"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#scrim)"/>
  <style>
    .t {
      font-family: "Baloo 2", "Arial Black", "DejaVu Sans", sans-serif;
      font-weight: 900;
      font-size: ${size}px;
      fill: #FFD84D;
      stroke: #101418;
      stroke-width: ${Math.round(size * 0.13)}px;
      paint-order: stroke fill;
      letter-spacing: -2px;
    }
  </style>
  ${lines}
</svg>`);
}

export async function buildThumbnail(
  episodeNumber: number,
  metadata: EpisodeMetadata,
  cfg: ShowConfig,
  force = false,
): Promise<string> {
  const out = ep.thumbnail(episodeNumber);
  if (exists(out) && !force) {
    log.dim('thumbnail cached');
    return out;
  }

  log.step('Making the thumbnail');
  const { buffer } = await generatePlate({
    model: cfg.models.image,
    label: 'thumbnail',
    width: W,
    height: H,
    cfg,
    prompt: [
      metadata.thumbnailPrompt,
      '',
      `ART STYLE: ${cfg.artStyle.prompt}`,
      `AVOID: ${cfg.artStyle.negative}`,
      '',
      'THUMBNAIL REQUIREMENTS:',
      '- One clear subject, very large in frame, with one unmistakable emotion.',
      '- Bold, simple shapes that stay readable at 240 pixels wide.',
      '- High contrast between the subject and the background.',
      '- Leave the bottom-left third relatively empty and dark — text goes there.',
      '- Absolutely no text, letters, numbers or logos in the image.',
      '- 16:9 landscape.',
    ].join('\n'),
  });

  let image = sharp(buffer).resize(W, H, { fit: 'cover' }).composite([{ input: textOverlay(metadata.thumbnailText) }]);

  // Step quality down until it fits under YouTube's 2 MB ceiling.
  let quality = 92;
  let encoded = await image.jpeg({ quality }).toBuffer();
  while (encoded.length > 2_000_000 && quality > 55) {
    quality -= 8;
    image = sharp(buffer).resize(W, H, { fit: 'cover' }).composite([{ input: textOverlay(metadata.thumbnailText) }]);
    encoded = await image.jpeg({ quality }).toBuffer();
  }

  fs.writeFileSync(out, encoded);
  log.ok(`thumbnail — ${(encoded.length / 1024).toFixed(0)} KB at q${quality}`);
  return out;
}
