import fs from 'node:fs';
import path from 'node:path';
import { ep, ASSETS, ensureDir, exists } from '../core/paths.ts';
import { log } from '../core/log.ts';

/*
 * Remotion serves assets from a public directory and addresses them with
 * staticFile(). Our art and audio live in assets/ and out/, so each episode
 * gets a public dir that links those in. Symlinks keep it instant even when
 * an episode has 400 MB of dialogue WAVs; a copy is used where symlinks are
 * not permitted (some Windows setups).
 */

export function publicDirFor(n: number): string {
  return ensureDir(path.join(ep.root(n), 'public'));
}

function link(target: string, linkPath: string): void {
  if (!exists(target)) return;
  try {
    if (fs.existsSync(linkPath)) {
      const stat = fs.lstatSync(linkPath);
      if (stat.isSymbolicLink() && fs.readlinkSync(linkPath) === target) return;
      fs.rmSync(linkPath, { recursive: true, force: true });
    }
    fs.symlinkSync(target, linkPath, 'junction');
  } catch {
    fs.rmSync(linkPath, { recursive: true, force: true });
    fs.cpSync(target, linkPath, { recursive: true });
    log.dim(`copied ${path.basename(target)} into the public dir (symlinks unavailable)`);
  }
}

/** Wires up out/ep-NNN/public/{backgrounds,voice,rigs,veo,audio}. */
export function preparePublicDir(n: number): string {
  const pub = publicDirFor(n);
  link(ep.backgrounds(n), path.join(pub, 'backgrounds'));
  link(ep.voice(n), path.join(pub, 'voice'));
  link(path.join(ASSETS, 'rigs'), path.join(pub, 'rigs'));
  link(path.join(ASSETS, 'music'), path.join(pub, 'music'));
  link(path.join(ASSETS, 'sfx'), path.join(pub, 'sfx'));
  const veo = path.join(ep.root(n), 'veo');
  if (exists(veo)) link(veo, path.join(pub, 'veo'));
  return pub;
}

/** Convert an absolute asset path into a staticFile()-relative one. */
export function toPublicPath(absolute: string, episodeNumber: number): string {
  const n = episodeNumber;
  const map: [string, string][] = [
    [ep.backgrounds(n), 'backgrounds'],
    [ep.voice(n), 'voice'],
    [path.join(ASSETS, 'rigs'), 'rigs'],
    [path.join(ASSETS, 'music'), 'music'],
    [path.join(ASSETS, 'sfx'), 'sfx'],
    [path.join(ep.root(n), 'veo'), 'veo'],
  ];
  for (const [root, prefix] of map) {
    const rel = path.relative(root, absolute);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return `${prefix}/${rel.split(path.sep).join('/')}`;
    }
  }
  throw new Error(`${absolute} is outside every public-dir root; it cannot be served to Remotion.`);
}
