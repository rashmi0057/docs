import path from 'node:path';
import fs from 'node:fs';
import { generateImage } from '../core/gemini.ts';
import { log, progress } from '../core/log.ts';
import { rigDir, exists, writeJson, readJson } from '../core/paths.ts';
import { EMOTIONS, VISEMES, type Character, type RigAsset, type ShowConfig, type Viseme } from '../core/types.ts';
import { chromaKey, sliceGrid, save, readBase64, trimAlpha, CHROMA_HEX } from './image.ts';

/*
 * Character consistency is the whole ballgame for a long-form cartoon.
 * Re-prompting a character from text every shot gives you a different
 * person every shot. So we generate ONE reference sheet per character and
 * then produce every other asset by *editing that image*, which the image
 * model keeps on-model. The result is a puppet rig: a body per emotion,
 * a mouth per viseme, and open/closed eyes — composited at runtime.
 */

const VISEME_GRID: { key: Viseme; label: string }[] = [
  { key: 'A', label: 'lips pressed together, completely closed (as in "P", "B", "M")' },
  { key: 'B', label: 'slightly open with teeth nearly closed (as in "S", "T", "EE")' },
  { key: 'C', label: 'open in a relaxed oval (as in "EH", "AE")' },
  { key: 'D', label: 'wide open, jaw dropped (as in "AA" in "father")' },
  { key: 'E', label: 'moderately open and slightly rounded (as in "AO", "ER")' },
  { key: 'F', label: 'small and tightly puckered forward (as in "OO", "W")' },
  { key: 'G', label: 'upper teeth resting on lower lip (as in "F", "V")' },
  { key: 'H', label: 'open with the tongue tip raised and visible (as in "L")' },
  { key: 'X', label: 'neutral resting mouth, gently closed, no tension' },
];

function styleBlock(cfg: ShowConfig): string {
  return `ART STYLE: ${cfg.artStyle.prompt}\nAVOID: ${cfg.artStyle.negative}`;
}

async function referenceSheet(char: Character, cfg: ShowConfig): Promise<Buffer> {
  const raw = await generateImage({
    model: cfg.models.image,
    label: `${char.id} reference`,
    prompt: [
      `Character model sheet for a 2D animated cartoon.`,
      '',
      `CHARACTER: ${char.name}. ${char.description}`,
      `PERSONALITY (should read in the pose): ${char.personality}`,
      '',
      styleBlock(cfg),
      '',
      'COMPOSITION REQUIREMENTS — follow exactly:',
      '- A single full-body character, facing the viewer straight on, standing in a relaxed neutral pose.',
      '- Arms visible and away from the body. Both feet visible. Nothing cropped.',
      `- The background must be a completely flat, uniform ${CHROMA_HEX} magenta. No gradient, no shadow, no floor, no props.`,
      '- No text, no labels, no colour swatches, no multiple views, no border.',
      '- Neutral facial expression with the mouth gently closed and eyes open.',
      '- Centre the character with a small even margin on all sides.',
      '- Portrait orientation, tall.',
    ].join('\n'),
  });
  return raw;
}

async function emotionSprite(
  char: Character,
  cfg: ShowConfig,
  emotion: string,
  refB64: string,
): Promise<Buffer> {
  return generateImage({
    model: cfg.models.image,
    label: `${char.id}/${emotion}`,
    refs: [{ mimeType: 'image/png', base64: refB64 }],
    prompt: [
      `Redraw this exact character showing a clear "${emotion}" expression.`,
      '',
      'ABSOLUTE REQUIREMENTS:',
      '- Identical character: same face shape, same hair, same clothing, same colours, same proportions.',
      '- Identical framing: same camera distance, same pose, same position and scale within the frame, same canvas size.',
      `- Keep the background flat uniform ${CHROMA_HEX} magenta.`,
      `- Change ONLY the facial expression and body language to read as "${emotion}".`,
      '- Keep the mouth gently closed — a separate mouth layer is composited on top.',
      '- Keep the eyes open and unobstructed.',
      '- No text, no labels, no border.',
    ].join('\n'),
  });
}

async function mouthSheet(char: Character, cfg: ShowConfig, refB64: string): Promise<Buffer> {
  return generateImage({
    model: cfg.models.image,
    label: `${char.id} mouths`,
    refs: [{ mimeType: 'image/png', base64: refB64 }],
    prompt: [
      `A lip-sync mouth chart for this exact character, drawn in the same style, line weight and colours as the reference.`,
      '',
      'LAYOUT — follow exactly:',
      `- A 3 by 3 grid of 9 equal square cells on a flat uniform ${CHROMA_HEX} magenta background.`,
      '- Each cell contains ONLY the mouth and the immediately surrounding lips/chin skin — no eyes, no nose, no head outline.',
      '- Every mouth is the same scale, centred in its cell, drawn front-on.',
      '- No grid lines, no borders, no numbers, no letters, no labels of any kind.',
      '',
      'CELL CONTENTS, left to right then top to bottom:',
      ...VISEME_GRID.map((v, i) => `${i + 1}. ${v.label}`),
    ].join('\n'),
  });
}

async function eyeSheet(char: Character, cfg: ShowConfig, refB64: string): Promise<Buffer> {
  return generateImage({
    model: cfg.models.image,
    label: `${char.id} eyes`,
    refs: [{ mimeType: 'image/png', base64: refB64 }],
    prompt: [
      `An eye chart for this exact character, drawn in the same style, line weight and colours as the reference.`,
      '',
      'LAYOUT — follow exactly:',
      `- Two equal cells side by side on a flat uniform ${CHROMA_HEX} magenta background.`,
      '- Each cell contains ONLY the pair of eyes and eyebrows — no nose, no mouth, no head outline.',
      '- Left cell: eyes fully open, looking straight ahead.',
      '- Right cell: eyes fully closed, lids down, in a natural mid-blink rest.',
      '- Identical scale and position between the two cells so they can be swapped in place.',
      '- No grid lines, no borders, no text.',
    ].join('\n'),
  });
}

/** Anchors say where the mouth/eye patches sit on the body, as 0..1 fractions. */
const DEFAULT_ANCHORS: RigAsset['anchors'] = {
  mouth: { x: 0.5, y: 0.185, scale: 0.11 },
  eyes: { x: 0.5, y: 0.13, scale: 0.2 },
};

function anchorsFor(charId: string): RigAsset['anchors'] {
  const file = path.join(rigDir(charId), 'anchors.json');
  if (exists(file)) {
    return { ...DEFAULT_ANCHORS, ...readJson<Partial<RigAsset['anchors']>>(file) } as RigAsset['anchors'];
  }
  writeJson(file, DEFAULT_ANCHORS);
  return DEFAULT_ANCHORS;
}

export function rigManifestPath(charId: string): string {
  return path.join(rigDir(charId), 'rig.json');
}

export function loadRig(charId: string): RigAsset | null {
  const file = rigManifestPath(charId);
  if (!exists(file)) return null;
  const rig = readJson<RigAsset>(file);
  // Anchors are hand-tuned far more often than art is regenerated.
  rig.anchors = anchorsFor(charId);
  return rig;
}

export async function buildRig(char: Character, cfg: ShowConfig, force = false): Promise<RigAsset> {
  const dir = rigDir(char.id);
  const existing = loadRig(char.id);
  if (existing && !force) {
    log.dim(`${char.name}: rig already built (--force to regenerate)`);
    return existing;
  }

  log.group(`${char.name} (${char.id})`);
  const refFile = path.join(dir, 'reference.png');

  if (!exists(refFile) || force) {
    const ref = await referenceSheet(char, cfg);
    save(refFile, ref);
    log.ok('reference sheet');
  } else {
    log.dim('reference sheet cached');
  }
  const refB64 = readBase64(refFile);

  // Bodies, one per emotion.
  const bodies: Record<string, string> = {};
  const bar = progress(`${char.id} expressions`, EMOTIONS.length);
  for (const emotion of EMOTIONS) {
    const out = path.join(dir, `body-${emotion}.png`);
    if (!exists(out) || force) {
      const raw = emotion === 'neutral'
        ? fs.readFileSync(refFile)
        : await emotionSprite(char, cfg, emotion, refB64);
      save(out, await trimAlpha(await chromaKey(raw)));
    }
    bodies[emotion] = out;
    bar.tick(emotion);
  }

  // Mouth visemes, sliced out of one 3x3 sheet.
  const mouths: Partial<Record<Viseme, string>> = {};
  const mouthSheetFile = path.join(dir, 'mouths-sheet.png');
  if (!exists(mouthSheetFile) || force) {
    save(mouthSheetFile, await mouthSheet(char, cfg, refB64));
  }
  const mouthCells = await sliceGrid(fs.readFileSync(mouthSheetFile), { cols: 3, rows: 3 });
  for (let i = 0; i < VISEME_GRID.length; i++) {
    const v = VISEME_GRID[i]!.key;
    const out = path.join(dir, `mouth-${v}.png`);
    save(out, await trimAlpha(await chromaKey(mouthCells[i]!)));
    mouths[v] = out;
  }
  log.ok(`${VISEMES.length} mouth shapes`);

  // Eyes open/closed for blinking.
  const eyeSheetFile = path.join(dir, 'eyes-sheet.png');
  if (!exists(eyeSheetFile) || force) {
    save(eyeSheetFile, await eyeSheet(char, cfg, refB64));
  }
  const eyeCells = await sliceGrid(fs.readFileSync(eyeSheetFile), { cols: 2, rows: 1 });
  const eyesOpen = save(path.join(dir, 'eyes-open.png'), await trimAlpha(await chromaKey(eyeCells[0]!)));
  const eyesClosed = save(path.join(dir, 'eyes-closed.png'), await trimAlpha(await chromaKey(eyeCells[1]!)));
  log.ok('eyes open/closed');

  const rig: RigAsset = {
    characterId: char.id,
    bodies,
    mouths,
    eyesOpen,
    eyesClosed,
    anchors: anchorsFor(char.id),
  };
  writeJson(rigManifestPath(char.id), rig);
  log.end();
  return rig;
}

export async function buildAllRigs(cfg: ShowConfig, force = false): Promise<Record<string, RigAsset>> {
  const rigs: Record<string, RigAsset> = {};
  for (const char of cfg.characters) {
    rigs[char.id] = await buildRig(char, cfg, force);
  }
  return rigs;
}
