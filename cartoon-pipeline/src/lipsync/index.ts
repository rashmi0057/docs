import { log } from '../core/log.ts';
import type { MouthCue, WordStamp } from '../core/types.ts';
import { estimateMouthCues, estimateWords } from './estimate.ts';
import { extractMouthCues, rhubarbAvailable } from './rhubarb.ts';

let warned = false;

export interface LipsyncResult {
  mouthCues: MouthCue[];
  words: WordStamp[];
  source: 'rhubarb' | 'estimated';
}

export async function lipsync(wavFile: string, text: string, duration: number): Promise<LipsyncResult> {
  if (await rhubarbAvailable()) {
    try {
      const mouthCues = await extractMouthCues(wavFile, text);
      if (mouthCues.length > 0) {
        // Rhubarb gives viseme timing but not word timing; captions still
        // need per-word stamps, and those stay estimated from the script.
        return { mouthCues, words: estimateWords(text, duration), source: 'rhubarb' };
      }
    } catch (err) {
      log.warn(`rhubarb failed on ${wavFile}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (!warned) {
    warned = true;
    log.warn('Rhubarb not found — using the built-in viseme estimator. Install it for noticeably better lip-sync: https://github.com/DanielSWolf/rhubarb-lip-sync/releases');
  }

  return {
    mouthCues: estimateMouthCues(text, duration),
    words: estimateWords(text, duration),
    source: 'estimated',
  };
}

export { estimateMouthCues, estimateWords };
