import fs from 'node:fs';
import path from 'node:path';
import { log } from '../core/log.ts';
import { loadEnv } from '../core/env.ts';
import { sleep } from '../core/gemini.ts';
import { ensureDir, exists } from '../core/paths.ts';

/*
 * Higgsfield (https://higgsfield.ai) client.
 *
 * Higgsfield is an aggregator: Sora 2, Veo 3.1, Kling 3.0, Seedance and
 * others behind one subscription and one async API, plus its own camera
 * control and character-consistency tooling. For this pipeline that is a
 * better shape than calling Veo directly — one credit pool instead of
 * per-second API billing, and a choice of model per shot.
 *
 * The transport below is written against the official Python SDK's source
 * (github.com/higgsfield-ai/higgsfield-client), so the URLs, the auth header
 * and the job lifecycle are the real ones:
 *
 *   POST {BASE}/{application}          → { request_id, status_url, cancel_url }
 *   GET  {status_url}                  → { status, ... , result when done }
 *   POST {cancel_url}
 *   POST {BASE}/files/generate-upload-url → { public_url, upload_url }
 *   PUT  {upload_url}                  (raw bytes, Content-Type set)
 *
 * Application ids are NOT hard-coded here. Higgsfield adds and renames models
 * frequently, so the id is configuration — copy the one you want from
 * https://docs.higgsfield.ai/docs and put it in .env or the show bible.
 */

const BASE_URL = process.env.HIGGSFIELD_BASE_URL || 'https://platform.higgsfield.ai';
const USER_AGENT = 'cartoon-pipeline/1.0';

export type HiggsfieldStatus =
  | 'queued' | 'in_progress' | 'completed' | 'failed' | 'nsfw' | 'canceled';

const DONE: HiggsfieldStatus[] = ['completed', 'failed', 'nsfw', 'canceled'];

export interface SubmitResponse {
  request_id: string;
  status_url: string;
  cancel_url: string;
}

export function higgsfieldCredentials(): string | null {
  loadEnv();
  if (process.env.HF_KEY) return process.env.HF_KEY;
  const key = process.env.HF_API_KEY;
  const secret = process.env.HF_API_SECRET;
  return key && secret ? `${key}:${secret}` : null;
}

export function higgsfieldEnabled(): boolean {
  return higgsfieldCredentials() !== null;
}

function authHeaders(): Record<string, string> {
  const cred = higgsfieldCredentials();
  if (!cred) {
    throw new Error(
      'Higgsfield credentials missing. Set HF_KEY="key:secret", or HF_API_KEY and HF_API_SECRET. ' +
      'Get them from https://cloud.higgsfield.ai/',
    );
  }
  return {
    // The SDK sends `Key <key>:<secret>` — not `Bearer`.
    Authorization: `Key ${cred}`,
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
  };
}

/** Absolute URLs come back from the API; relative ones need the base. */
function absolute(url: string): string {
  return url.startsWith('http') ? url : `${BASE_URL}${url.startsWith('/') ? '' : '/'}${url}`;
}

async function request(method: string, url: string, body?: unknown): Promise<unknown> {
  const res = await fetch(absolute(url), {
    method,
    headers: authHeaders(),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Higgsfield ${method} ${url} → ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

export async function submit(
  application: string,
  args: Record<string, unknown>,
  webhookUrl?: string,
): Promise<SubmitResponse> {
  const query = webhookUrl ? `?hf_webhook=${encodeURIComponent(webhookUrl)}` : '';
  const res = (await request('POST', `/${application.replace(/^\//, '')}${query}`, args)) as SubmitResponse;
  if (!res?.request_id || !res?.status_url) {
    throw new Error(`Higgsfield returned an unexpected submit response: ${JSON.stringify(res).slice(0, 200)}`);
  }
  return res;
}

export interface StatusPayload {
  status: HiggsfieldStatus;
  [key: string]: unknown;
}

export async function checkStatus(statusUrl: string): Promise<StatusPayload> {
  return (await request('GET', statusUrl)) as StatusPayload;
}

export async function cancel(cancelUrl: string): Promise<void> {
  await request('POST', cancelUrl).catch(() => undefined);
}

/** Submit and poll to completion. Returns the finished job payload. */
export async function run(opts: {
  application: string;
  arguments: Record<string, unknown>;
  timeoutMs?: number;
  pollMs?: number;
  label?: string;
}): Promise<StatusPayload> {
  const label = opts.label ?? opts.application;
  const submitted = await submit(opts.application, opts.arguments);
  log.dim(`higgsfield ${label} queued (${submitted.request_id})`);

  const timeoutMs = opts.timeoutMs ?? 15 * 60 * 1000;
  const pollMs = opts.pollMs ?? 5_000;
  const startedAt = Date.now();
  let lastStatus = '';

  for (;;) {
    if (Date.now() - startedAt > timeoutMs) {
      await cancel(submitted.cancel_url);
      throw new Error(`Higgsfield ${label} timed out after ${Math.round(timeoutMs / 60000)} min`);
    }
    await sleep(pollMs);

    const payload = await checkStatus(submitted.status_url);
    if (payload.status !== lastStatus) {
      lastStatus = payload.status;
      log.dim(`higgsfield ${label}: ${payload.status} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
    }
    if (!DONE.includes(payload.status)) continue;

    if (payload.status === 'completed') return payload;
    if (payload.status === 'nsfw') throw new Error(`Higgsfield ${label} was blocked as NSFW — rewrite the prompt.`);
    throw new Error(`Higgsfield ${label} finished as "${payload.status}": ${JSON.stringify(payload).slice(0, 300)}`);
  }
}

/* ------------------------------------------------------------------ *
 * Result extraction
 * ------------------------------------------------------------------ */

/**
 * Pull the first media URL out of a completed job. Result shapes vary by
 * model (`videos[0].url`, `images[0].url`, `output.url`, a bare string), so
 * this walks the payload rather than assuming one of them.
 */
export function extractMediaUrl(payload: unknown, kind: 'video' | 'image'): string | null {
  const VIDEO_EXT = /\.(mp4|webm|mov|m4v)(\?|$)/i;
  const IMAGE_EXT = /\.(png|jpe?g|webp)(\?|$)/i;
  const wanted = kind === 'video' ? VIDEO_EXT : IMAGE_EXT;

  const seen = new Set<unknown>();
  const candidates: string[] = [];

  const walk = (node: unknown): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      if (node.startsWith('http')) candidates.push(node);
      return;
    }
    if (typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    for (const value of Object.values(node as Record<string, unknown>)) walk(value);
  };
  walk(payload);

  // Prefer a URL whose extension matches what we asked for; fall back to the
  // first URL found, since some models serve media from extensionless paths.
  return candidates.find((u) => wanted.test(u)) ?? candidates[0] ?? null;
}

export async function downloadTo(url: string, outFile: string): Promise<string> {
  ensureDir(path.dirname(outFile));
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`Higgsfield download ${res.status} for ${url.slice(0, 120)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) throw new Error(`Higgsfield download produced ${buf.length} bytes`);
  fs.writeFileSync(outFile, buf);
  return outFile;
}

/* ------------------------------------------------------------------ *
 * Uploads — image-to-video needs the plate hosted somewhere reachable
 * ------------------------------------------------------------------ */

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
};

/** Uploads a local file and returns its public URL. */
export async function uploadFile(file: string): Promise<string> {
  if (!exists(file)) throw new Error(`Cannot upload missing file: ${file}`);
  const contentType = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

  const { public_url, upload_url } = (await request('POST', '/files/generate-upload-url', {
    content_type: contentType,
  })) as { public_url: string; upload_url: string };

  const put = await fetch(upload_url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: fs.readFileSync(file),
    signal: AbortSignal.timeout(300_000),
  });
  if (!put.ok) throw new Error(`Higgsfield upload PUT → ${put.status}`);

  return public_url;
}
