import { spawn } from 'node:child_process';
import { log } from './log.ts';

export interface RunResult { code: number; stdout: string; stderr: string }

export function run(cmd: string, args: string[], opts: { cwd?: string; quiet?: boolean } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => reject(new Error(`${cmd} could not be started: ${e.message}`)));
    child.on('close', (code) => {
      if (code !== 0 && !opts.quiet) log.dim(`${cmd} exited ${code}: ${stderr.trim().slice(0, 300)}`);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function runOrThrow(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<string> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd} failed (exit ${r.code}):\n${r.stderr.trim().slice(0, 800)}`);
  return r.stdout;
}

export async function hasBinary(cmd: string): Promise<boolean> {
  try {
    const r = await run(cmd, ['-version'], { quiet: true });
    if (r.code === 0) return true;
  } catch { /* fall through */ }
  try {
    const r = await run(cmd, ['--version'], { quiet: true });
    return r.code === 0;
  } catch {
    return false;
  }
}

/*
 * ffmpeg resolution order: an explicit FFMPEG_PATH, then a system install,
 * then the bundled ffmpeg-static binary. The bundled fallback means a fresh
 * clone can render without anyone installing anything system-wide.
 */
let resolvedFfmpeg: string | null = null;

export async function resolveFfmpeg(): Promise<string> {
  if (resolvedFfmpeg) return resolvedFfmpeg;
  if (process.env.FFMPEG_PATH) return (resolvedFfmpeg = process.env.FFMPEG_PATH);
  if (await hasBinary('ffmpeg')) return (resolvedFfmpeg = 'ffmpeg');
  try {
    const mod = await import('ffmpeg-static');
    const bundled = (mod.default ?? mod) as unknown as string;
    if (bundled) {
      log.dim('using the bundled ffmpeg-static binary');
      return (resolvedFfmpeg = bundled);
    }
  } catch { /* not installed */ }
  return (resolvedFfmpeg = 'ffmpeg');
}

export const ffmpegBin = () => resolvedFfmpeg ?? process.env.FFMPEG_PATH ?? 'ffmpeg';
export const rhubarbBin = () => process.env.RHUBARB_PATH || 'rhubarb';
export const edgeTtsBin = () => process.env.EDGE_TTS_PATH || 'edge-tts';

export async function ffmpeg(args: string[]): Promise<string> {
  const bin = await resolveFfmpeg();
  return runOrThrow(bin, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}
