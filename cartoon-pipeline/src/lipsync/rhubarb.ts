import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { run, rhubarbBin, hasBinary } from '../core/exec.ts';
import type { MouthCue, Viseme } from '../core/types.ts';

/*
 * Rhubarb Lip Sync (github.com/DanielSWolf/rhubarb-lip-sync) is a free,
 * offline, MIT-licensed viseme extractor. Drop the binary on PATH or set
 * RHUBARB_PATH and every line gets real audio-driven mouth shapes.
 * Passing the known dialogue text via --dialogFile makes it markedly better.
 */

let available: boolean | null = null;

export async function rhubarbAvailable(): Promise<boolean> {
  if (available === null) available = await hasBinary(rhubarbBin());
  return available;
}

interface RhubarbOutput {
  mouthCues: { start: number; end: number; value: string }[];
}

export async function extractMouthCues(wavFile: string, dialogue: string): Promise<MouthCue[]> {
  const dialogFile = path.join(os.tmpdir(), `rhubarb-${path.basename(wavFile)}.txt`);
  fs.writeFileSync(dialogFile, dialogue);
  try {
    const res = await run(rhubarbBin(), [
      '-f', 'json',
      '-r', 'phonetic',       // no external speech recogniser needed
      '--dialogFile', dialogFile,
      '--machineReadable',
      wavFile,
    ], { quiet: true });

    if (res.code !== 0) throw new Error(res.stderr.trim().slice(0, 200) || `rhubarb exited ${res.code}`);

    const parsed = JSON.parse(res.stdout) as RhubarbOutput;
    return parsed.mouthCues.map((c) => ({
      start: c.start,
      end: c.end,
      value: (c.value as Viseme) ?? 'X',
    }));
  } finally {
    if (fs.existsSync(dialogFile)) fs.unlinkSync(dialogFile);
  }
}
