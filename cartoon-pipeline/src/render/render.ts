import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { bundle } from '@remotion/bundler';
import { selectComposition, renderMedia } from '@remotion/renderer';
import { ROOT, ep, exists, ensureDir } from '../core/paths.ts';
import { publicDirFor } from '../build/publicDir.ts';
import { ffmpeg, resolveFfmpeg, hasBinary } from '../core/exec.ts';
import { log } from '../core/log.ts';
import { collectAttributions, musicLibrary } from '../audio/library.ts';
import { findBrowser } from './browser.ts';
import type { Timeline } from '../core/types.ts';

/*
 * Why chunked
 * -----------
 * A 22-minute 1080p30 episode is ~40,000 frames. Rendering that as one
 * renderMedia call means: a single Chromium leak takes the whole run with
 * it, there is no resume after a crash, and progress is opaque for an hour.
 * Rendering in ~2-minute chunks makes the job restartable, parallelisable
 * across runs, and lets a failure cost two minutes instead of ninety.
 *
 * Chunks are encoded with identical settings so they concatenate by stream
 * copy — no re-encode, no generation loss, seconds instead of minutes.
 */

const CHUNK_SECONDS = 120;

export interface RenderOptions {
  episodeNumber: number;
  timeline: Timeline;
  concurrency?: number;
  chunkSeconds?: number;
  force?: boolean;
  /** Render only the first N seconds — for checking a look without the wait. */
  previewSeconds?: number;
}

function creditLines(): string[] {
  const lines = collectAttributions(musicLibrary());
  return lines.length ? ['Music', ...lines] : [];
}

export async function renderEpisode(opts: RenderOptions): Promise<string> {
  const { episodeNumber, timeline } = opts;
  const fps = timeline.fps;
  const chunkFrames = Math.max(fps, Math.round((opts.chunkSeconds ?? CHUNK_SECONDS) * fps));

  const totalFrames = opts.previewSeconds
    ? Math.min(timeline.durationInFrames, Math.round(opts.previewSeconds * fps))
    : timeline.durationInFrames;

  if (!(await hasBinary(await resolveFfmpeg()))) {
    throw new Error('ffmpeg is required to join the rendered chunks. Install it, or set FFMPEG_PATH.');
  }

  log.step('Bundling the Remotion project');
  const publicDir = publicDirFor(episodeNumber);
  const serveUrl = await bundle({
    entryPoint: path.join(ROOT, 'remotion', 'src', 'index.ts'),
    publicDir,
    onProgress: (p) => { if (p % 25 === 0) log.dim(`bundling ${p}%`); },
  });
  log.ok('bundle ready');

  const inputProps = {
    timeline,
    bedDb: -22,
    duckDb: -14,
    creditLines: creditLines(),
  };

  const browserExecutable = findBrowser();
  const composition = await selectComposition({ serveUrl, id: 'Episode', inputProps, browserExecutable });

  const chunkDir = ep.chunks(episodeNumber);
  const concurrency = opts.concurrency ?? Math.max(1, Math.min(8, os.cpus().length - 1));
  const chunkCount = Math.ceil(totalFrames / chunkFrames);

  log.step(`Rendering ${totalFrames} frames (${(totalFrames / fps / 60).toFixed(1)} min) in ${chunkCount} chunks, concurrency ${concurrency}`);

  const chunkFiles: string[] = [];
  const startedAt = Date.now();

  for (let i = 0; i < chunkCount; i++) {
    const from = i * chunkFrames;
    const to = Math.min(totalFrames - 1, from + chunkFrames - 1);
    const file = path.join(chunkDir, `chunk-${String(i).padStart(4, '0')}.mp4`);
    chunkFiles.push(file);

    if (exists(file) && !opts.force) {
      log.dim(`chunk ${i + 1}/${chunkCount} cached`);
      continue;
    }

    let lastLogged = -1;
    await renderMedia({
      composition,
      serveUrl,
      codec: 'h264',
      outputLocation: file,
      inputProps,
      frameRange: [from, to],
      concurrency,
      crf: 20,
      jpegQuality: 90,
      imageFormat: 'jpeg',
      pixelFormat: 'yuv420p',
      audioCodec: 'aac',
      // Chromium in a long render is happier without the GPU sandbox.
      chromiumOptions: { gl: 'angle' },
      browserExecutable,
      onProgress: ({ progress }) => {
        const pct = Math.round(progress * 100);
        if (pct >= lastLogged + 20) {
          lastLogged = pct;
          process.stdout.write(`\r  chunk ${i + 1}/${chunkCount} — ${pct}%   `);
        }
      },
    });
    process.stdout.write('\n');

    const elapsed = (Date.now() - startedAt) / 1000;
    const eta = (elapsed / (i + 1)) * (chunkCount - i - 1);
    log.ok(`chunk ${i + 1}/${chunkCount} done${i + 1 < chunkCount ? ` — about ${Math.round(eta / 60)} min left` : ''}`);
  }

  log.step('Joining chunks');
  const listFile = path.join(chunkDir, 'concat.txt');
  /*
   * Basenames, not absolute paths. ffmpeg's concat demuxer resolves relative
   * entries against the list file's own directory, and the chunks are always
   * its siblings. An absolute Windows path would be mangled here, because the
   * demuxer treats a backslash as an escape character: E:\\youtube\\out would
   * be read as E:youtubeout. Single quotes still need escaping either way.
   */
  fs.writeFileSync(
    listFile,
    chunkFiles.map((f) => `file '${path.basename(f).replace(/'/g, "'\\''")}'`).join('\n'),
  );

  const out = opts.previewSeconds
    ? path.join(ep.root(episodeNumber), `preview-${opts.previewSeconds}s.mp4`)
    : ep.video(episodeNumber);

  await ffmpeg([
    '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy',
    '-movflags', '+faststart',   // lets YouTube start processing before the full upload lands
    out,
  ]);

  const mb = fs.statSync(out).size / 1024 / 1024;
  log.ok(`${path.basename(out)} — ${mb.toFixed(0)} MB in ${((Date.now() - startedAt) / 60000).toFixed(1)} min`);
  return out;
}

export function cleanChunks(episodeNumber: number): void {
  const dir = ep.chunks(episodeNumber);
  if (exists(dir)) fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);
}
