import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Generated art comes back on a flat chroma background because the image
 * models are unreliable at true alpha. We key it out ourselves.
 */
export const CHROMA = { r: 255, g: 0, b: 255 } as const;
export const CHROMA_HEX = '#FF00FF';

/** Distance in RGB space below which a pixel counts as background. */
const DEFAULT_TOLERANCE = 110;

export async function chromaKey(input: Buffer, tolerance = DEFAULT_TOLERANCE): Promise<Buffer> {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const px = new Uint8ClampedArray(data);
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i]!, g = px[i + 1]!, b = px[i + 2]!;
    const dist = Math.hypot(r - CHROMA.r, g - CHROMA.g, b - CHROMA.b);

    if (dist < tolerance) {
      px[i + 3] = 0;
    } else if (dist < tolerance * 1.7) {
      // Feathered edge: fade alpha and pull the magenta fringe out of the
      // colour so keyed sprites don't glow purple against dark plates.
      const t = (dist - tolerance) / (tolerance * 0.7);
      px[i + 3] = Math.round(px[i + 3]! * t);
      px[i] = Math.round(r * 0.5 + g * 0.5);
      px[i + 2] = Math.round(b * 0.5 + g * 0.5);
    }
  }

  return sharp(Buffer.from(px.buffer), {
    raw: { width: info.width, height: info.height, channels: 4 },
  }).png().toBuffer();
}

/** Crop away fully transparent margins so anchor maths is predictable. */
export async function trimAlpha(input: Buffer): Promise<Buffer> {
  return sharp(input).trim({ threshold: 1 }).png().toBuffer();
}

export interface GridSpec { cols: number; rows: number }

/** Slice a sprite sheet into row-major cells. */
export async function sliceGrid(input: Buffer, spec: GridSpec): Promise<Buffer[]> {
  const meta = await sharp(input).metadata();
  const W = meta.width!;
  const H = meta.height!;
  const cw = Math.floor(W / spec.cols);
  const ch = Math.floor(H / spec.rows);

  const cells: Buffer[] = [];
  for (let row = 0; row < spec.rows; row++) {
    for (let col = 0; col < spec.cols; col++) {
      cells.push(
        await sharp(input)
          .extract({ left: col * cw, top: row * ch, width: cw, height: ch })
          .png()
          .toBuffer(),
      );
    }
  }
  return cells;
}

export async function fitTo(input: Buffer, width: number, height: number): Promise<Buffer> {
  return sharp(input).resize(width, height, { fit: 'cover', position: 'centre' }).png().toBuffer();
}

/** Scale a sprite so its height is `height` px, preserving aspect and alpha. */
export async function scaleToHeight(input: Buffer, height: number): Promise<Buffer> {
  return sharp(input).resize({ height, fit: 'inside', withoutEnlargement: false }).png().toBuffer();
}

export function save(file: string, buf: Buffer): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return file;
}

export const toBase64 = (buf: Buffer) => buf.toString('base64');
export const readBase64 = (file: string) => fs.readFileSync(file).toString('base64');

export async function dimensions(file: string): Promise<{ width: number; height: number }> {
  const m = await sharp(file).metadata();
  return { width: m.width ?? 0, height: m.height ?? 0 };
}
