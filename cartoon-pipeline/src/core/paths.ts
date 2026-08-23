import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');

export const OUT = path.join(ROOT, 'out');
export const ASSETS = path.join(ROOT, 'assets');
export const CONFIG_FILE = path.join(ROOT, 'config', 'show.config.json');
/** Append-only record of every episode ever made. The originality gate reads it. */
export const LEDGER = path.join(OUT, 'series-ledger.json');

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** All artifacts for one episode live under out/ep-007/. */
export function episodeDir(n: number): string {
  return ensureDir(path.join(OUT, `ep-${String(n).padStart(3, '0')}`));
}

export const ep = {
  root: (n: number) => episodeDir(n),
  script: (n: number) => path.join(episodeDir(n), 'script.json'),
  timeline: (n: number) => path.join(episodeDir(n), 'timeline.json'),
  metadata: (n: number) => path.join(episodeDir(n), 'metadata.json'),
  review: (n: number) => path.join(episodeDir(n), 'REVIEW.md'),
  backgrounds: (n: number) => ensureDir(path.join(episodeDir(n), 'backgrounds')),
  voice: (n: number) => ensureDir(path.join(episodeDir(n), 'voice')),
  mix: (n: number) => ensureDir(path.join(episodeDir(n), 'mix')),
  chunks: (n: number) => ensureDir(path.join(episodeDir(n), 'chunks')),
  video: (n: number) => path.join(episodeDir(n), `episode-${String(n).padStart(3, '0')}.mp4`),
  thumbnail: (n: number) => path.join(episodeDir(n), 'thumbnail.jpg'),
};

/** Character rigs are series-level: generated once, reused every episode. */
export const rigDir = (characterId: string) =>
  ensureDir(path.join(ASSETS, 'rigs', characterId));

export function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function writeJson(file: string, data: unknown): void {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

export function exists(file: string): boolean {
  return fs.existsSync(file);
}
