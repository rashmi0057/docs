import fs from 'node:fs';

/**
 * Gemini TTS returns headerless 16-bit signed little-endian PCM.
 * Rhubarb, ffmpeg and Remotion all want a real container, so bolt on a header.
 */
export function pcmToWav(pcm: Buffer, sampleRate = 24_000, channels = 1, bitsPerSample = 16): Buffer {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);          // PCM chunk size
  header.writeUInt16LE(1, 20);           // format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

export function writeWav(file: string, pcm: Buffer, sampleRate = 24_000): void {
  fs.writeFileSync(file, pcmToWav(pcm, sampleRate));
}

/** Duration in seconds, read straight from the WAV header. No ffprobe needed. */
export function wavDuration(file: string): number {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(64);
    fs.readSync(fd, head, 0, 64, 0);
    if (head.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${file} is not a WAV`);
    const sampleRate = head.readUInt32LE(24);
    const byteRate = head.readUInt32LE(28);

    // Walk chunks to find `data` — some encoders insert LIST/fact first.
    let offset = 12;
    const size = fs.fstatSync(fd).size;
    const chunk = Buffer.alloc(8);
    while (offset + 8 <= size) {
      fs.readSync(fd, chunk, 0, 8, offset);
      const id = chunk.toString('ascii', 0, 4);
      const len = chunk.readUInt32LE(4);
      if (id === 'data') return len / (byteRate || sampleRate * 2);
      offset += 8 + len + (len % 2);
    }
    throw new Error(`No data chunk in ${file}`);
  } finally {
    fs.closeSync(fd);
  }
}

/** Trim leading/trailing digital silence so lines don't drift out of sync. */
export function trimSilence(pcm: Buffer, threshold = 500, keepMs = 60, sampleRate = 24_000): Buffer {
  const samples = pcm.length / 2;
  const keep = Math.round((keepMs / 1000) * sampleRate);

  let first = 0;
  while (first < samples && Math.abs(pcm.readInt16LE(first * 2)) < threshold) first++;
  let last = samples - 1;
  while (last > first && Math.abs(pcm.readInt16LE(last * 2)) < threshold) last--;
  if (first >= last) return pcm;

  const start = Math.max(0, first - keep);
  const end = Math.min(samples, last + keep);
  return pcm.subarray(start * 2, end * 2);
}

/** Append `seconds` of silence — how `holdAfter` comic beats get their air. */
export function padSilence(pcm: Buffer, seconds: number, sampleRate = 24_000): Buffer {
  if (seconds <= 0) return pcm;
  return Buffer.concat([pcm, Buffer.alloc(Math.round(seconds * sampleRate) * 2)]);
}
