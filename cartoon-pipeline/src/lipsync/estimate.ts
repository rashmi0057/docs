import type { MouthCue, Viseme, WordStamp } from '../core/types.ts';

/*
 * A phoneme-ish viseme estimator used when Rhubarb is not installed.
 * It is not as good as real audio analysis, but it is deterministic,
 * dependency-free, and at 30 fps a viewer reads it as talking.
 */

/** Map a letter to the Rhubarb mouth shape that best covers it. */
function visemeForChar(c: string, next: string): Viseme {
  switch (c) {
    case 'p': case 'b': case 'm': return 'A';
    case 'f': case 'v': return 'G';
    case 'l': return 'H';
    case 'w': case 'u': return 'F';
    case 'o': return next === 'o' || next === 'u' ? 'F' : 'E';
    case 'a': return 'D';
    case 'e': case 'i': return 'C';
    case 'r': return 'E';
    case 's': case 't': case 'd': case 'n': case 'z': case 'k': case 'g':
    case 'c': case 'j': case 'q': case 'x': case 'y': case 'h': return 'B';
    default: return 'B';
  }
}

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);

/** Split a word into crude syllable-sized chunks. */
function chunks(word: string): string[] {
  const out: string[] = [];
  let cur = '';
  let sawVowel = false;
  for (const ch of word) {
    cur += ch;
    if (VOWELS.has(ch)) sawVowel = true;
    else if (sawVowel && cur.length >= 2) { out.push(cur); cur = ''; sawVowel = false; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [word];
}

export function estimateWords(text: string, duration: number): WordStamp[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length || duration <= 0) return [];

  // Weight by length, plus extra dwell on words ending in punctuation.
  const weights = words.map((w) => {
    const base = Math.max(2, w.replace(/[^a-zA-Z0-9']/g, '').length);
    const pause = /[.,!?;:—]$/.test(w) ? 2.2 : 0;
    return base + pause;
  });
  const total = weights.reduce((a, b) => a + b, 0);

  const stamps: WordStamp[] = [];
  let t = 0;
  for (let i = 0; i < words.length; i++) {
    const dur = (weights[i]! / total) * duration;
    stamps.push({ word: words[i]!, start: t, end: t + dur });
    t += dur;
  }
  return stamps;
}

export function estimateMouthCues(text: string, duration: number): MouthCue[] {
  const words = estimateWords(text, duration);
  if (!words.length) return [{ start: 0, end: duration, value: 'X' }];

  const cues: MouthCue[] = [];
  for (const w of words) {
    const clean = w.word.toLowerCase().replace(/[^a-z']/g, '');
    const trailingPause = /[.,!?;:—]$/.test(w.word);
    const span = w.end - w.start;
    // Reserve the tail of a punctuated word for a closed mouth.
    const speakSpan = trailingPause ? span * 0.6 : span;

    const parts = clean ? chunks(clean) : [];
    if (!parts.length) { cues.push({ start: w.start, end: w.end, value: 'X' }); continue; }

    const each = speakSpan / parts.length;
    parts.forEach((part, i) => {
      const letters = part.split('');
      const vowelIdx = letters.findIndex((c) => VOWELS.has(c));
      const pick = vowelIdx >= 0 ? vowelIdx : 0;
      const value = visemeForChar(letters[pick]!, letters[pick + 1] ?? '');
      cues.push({ start: w.start + i * each, end: w.start + (i + 1) * each, value });
    });

    if (trailingPause) cues.push({ start: w.start + speakSpan, end: w.end, value: 'X' });
  }

  // Always rest at the very end so the mouth closes when the line stops.
  const last = cues.at(-1)!;
  if (last.value !== 'X') cues.push({ start: last.end, end: duration, value: 'X' });
  else last.end = duration;

  return cues.filter((c) => c.end > c.start);
}
