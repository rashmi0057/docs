import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { generateSpeech, TTS_SAMPLE_RATE } from '../core/gemini.ts';
import { edgeTtsBin, ffmpeg, hasBinary } from '../core/exec.ts';
import { log } from '../core/log.ts';
import { trimSilence, padSilence, writeWav } from '../core/wav.ts';
import type { Character } from '../core/types.ts';

/*
 * Two voice providers, both usable at zero marginal cost:
 *
 *  - gemini : the good one. Real performance direction ("dry, gravelly,
 *             lands jokes flat"), 30 prebuilt voices, 24 kHz PCM. Covered by
 *             a Gemini API key; the free tier rate-limits but does not bill.
 *  - edge   : Microsoft Edge's read-aloud voices via the `edge-tts` Python
 *             package. Completely free, no key, no cap, hundreds of voices.
 *             No performance direction, so it is the fallback, not the plan.
 *
 * Both land as 24 kHz mono WAV so everything downstream is provider-agnostic.
 */

export type TtsProvider = 'gemini' | 'edge';

let edgeAvailable: boolean | null = null;

async function haveEdge(): Promise<boolean> {
  if (edgeAvailable === null) edgeAvailable = await hasBinary(edgeTtsBin());
  return edgeAvailable;
}

/** Rough en-US mapping so a Gemini cast still sounds cast on the free path. */
const EDGE_FALLBACK_VOICES = [
  'en-US-GuyNeural', 'en-US-JennyNeural', 'en-US-DavisNeural', 'en-US-AriaNeural',
  'en-US-TonyNeural', 'en-US-SaraNeural', 'en-GB-RyanNeural', 'en-GB-SoniaNeural',
];

export function edgeVoiceFor(char: Character): string {
  if (char.voice.provider === 'edge') return char.voice.name;
  // Stable per-character pick so a character keeps the same fallback voice.
  let h = 0;
  for (const c of char.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return EDGE_FALLBACK_VOICES[h % EDGE_FALLBACK_VOICES.length]!;
}

async function speakEdge(text: string, voice: string): Promise<Buffer> {
  const tmp = path.join(os.tmpdir(), `edge-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const mp3 = `${tmp}.mp3`;
  const wav = `${tmp}.wav`;
  try {
    const { runOrThrow } = await import('../core/exec.ts');
    await runOrThrow(edgeTtsBin(), ['--voice', voice, '--text', text, '--write-media', mp3]);
    await ffmpeg(['-i', mp3, '-ar', String(TTS_SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', wav]);
    // Strip the 44-byte header — callers work in raw PCM.
    return fs.readFileSync(wav).subarray(44);
  } finally {
    for (const f of [mp3, wav]) if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}

export interface SpeakOptions {
  text: string;
  character: Character;
  model: string;
  /** Seconds of silence appended after the line, for comic timing. */
  holdAfter?: number;
  outFile: string;
}

/** Synthesises one line to a 24 kHz mono WAV. Returns the provider used. */
export async function speakLine(opts: SpeakOptions): Promise<TtsProvider> {
  const { text, character, model, outFile } = opts;
  let pcm: Buffer;
  let provider: TtsProvider = 'gemini';

  try {
    if (character.voice.provider === 'edge') throw new Error('configured for edge');
    pcm = await generateSpeech({
      model,
      text,
      voiceName: character.voice.name,
      direction: character.voice.styleDirection,
      label: `tts ${character.id}`,
    });
  } catch (err) {
    if (!(await haveEdge())) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== 'configured for edge') {
      log.warn(`Gemini TTS failed for ${character.id} (${msg.slice(0, 70)}) — using edge-tts`);
    }
    pcm = await speakEdge(text, edgeVoiceFor(character));
    provider = 'edge';
  }

  const shaped = padSilence(trimSilence(pcm), opts.holdAfter ?? 0, TTS_SAMPLE_RATE);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  writeWav(outFile, shaped, TTS_SAMPLE_RATE);
  return provider;
}
