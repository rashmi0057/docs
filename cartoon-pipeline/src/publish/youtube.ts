import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { google, type youtube_v3 } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { ROOT } from '../core/paths.ts';
import { loadEnv } from '../core/env.ts';
import { log } from '../core/log.ts';

/*
 * YouTube upload via the Data API v3.
 *
 * Quota reality check: an upload costs 1,600 units against a default daily
 * quota of 10,000, so a fresh project can publish about six videos a day.
 * A thumbnail set costs another 50. Ask Google for a quota increase before
 * planning anything higher-volume than that.
 *
 * Also: videos uploaded by an API client that has not been through Google's
 * API compliance audit are locked to private, regardless of what you pass
 * as the privacy status. That is expected, not a bug in this code.
 */

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

function tokenFile(): string {
  return path.resolve(ROOT, process.env.YOUTUBE_TOKEN_FILE || '.youtube-token.json');
}

function oauthClient(): OAuth2Client {
  loadEnv();
  const id = process.env.YOUTUBE_CLIENT_ID;
  const secret = process.env.YOUTUBE_CLIENT_SECRET;
  if (!id || !secret) {
    throw new Error(
      'YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET are not set. Create an OAuth "Desktop app" client in ' +
      'Google Cloud Console with the YouTube Data API v3 enabled, then put them in .env.',
    );
  }
  // The OOB flow is retired, so a desktop client uses a loopback redirect.
  return new google.auth.OAuth2(id, secret, 'http://localhost:8765');
}

/** One-time interactive consent. Writes a refresh token to disk. */
export async function authorize(): Promise<void> {
  const client = oauthClient();
  const url = client.generateAuthUrl({ access_type: 'offline', scope: SCOPES, prompt: 'consent' });

  console.log('\nOpen this URL, approve access, then paste the full redirect URL you land on:\n');
  console.log(url + '\n');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('Redirect URL (or just the code): ')).trim();
  rl.close();

  let code = answer;
  try { code = new URL(answer).searchParams.get('code') ?? answer; } catch { /* raw code pasted */ }

  const { tokens } = await client.getToken(code);
  fs.writeFileSync(tokenFile(), JSON.stringify(tokens, null, 2));
  fs.chmodSync(tokenFile(), 0o600);
  log.ok(`Saved credentials to ${path.basename(tokenFile())}`);
}

function authorizedClient(): OAuth2Client {
  const file = tokenFile();
  if (!fs.existsSync(file)) {
    throw new Error(`No YouTube credentials. Run: npm run publish -- --auth`);
  }
  const client = oauthClient();
  client.setCredentials(JSON.parse(fs.readFileSync(file, 'utf8')));
  // Persist refreshed tokens so consent is genuinely one-time.
  client.on('tokens', (t) => {
    const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...existing, ...t }, null, 2));
  });
  return client;
}

export interface UploadOptions {
  videoFile: string;
  thumbnailFile?: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  madeForKids: boolean;
  privacyStatus: 'private' | 'unlisted' | 'public';
  publishAt?: string;
  playlistId?: string;
}

export async function uploadEpisode(opts: UploadOptions): Promise<string> {
  const auth = authorizedClient();
  const yt = google.youtube({ version: 'v3', auth });

  const size = fs.statSync(opts.videoFile).size;
  log.step(`Uploading ${path.basename(opts.videoFile)} (${(size / 1024 / 1024).toFixed(0)} MB)`);

  const status: youtube_v3.Schema$VideoStatus = {
    // A scheduled publish requires the video to start private.
    privacyStatus: opts.publishAt ? 'private' : opts.privacyStatus,
    selfDeclaredMadeForKids: opts.madeForKids,
    ...(opts.publishAt ? { publishAt: opts.publishAt } : {}),
  };

  let lastPct = -1;
  const res = await yt.videos.insert(
    {
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title: opts.title,
          description: opts.description,
          tags: opts.tags,
          categoryId: opts.categoryId,
        },
        status,
      },
      media: { body: fs.createReadStream(opts.videoFile) },
    },
    {
      onUploadProgress: (evt: { bytesRead: number }) => {
        const pct = Math.round((evt.bytesRead / size) * 100);
        if (pct >= lastPct + 5) {
          lastPct = pct;
          process.stdout.write(`\r  uploading ${pct}%   `);
        }
      },
    },
  );
  process.stdout.write('\n');

  const videoId = res.data.id;
  if (!videoId) throw new Error('Upload succeeded but YouTube returned no video id.');
  log.ok(`https://youtu.be/${videoId}`);

  if (opts.thumbnailFile && fs.existsSync(opts.thumbnailFile)) {
    try {
      await yt.thumbnails.set({ videoId, media: { body: fs.createReadStream(opts.thumbnailFile) } });
      log.ok('thumbnail set');
    } catch (err) {
      // Custom thumbnails need a verified channel — worth flagging, not fatal.
      log.warn(`Thumbnail rejected: ${err instanceof Error ? err.message : String(err)}`);
      log.dim('Custom thumbnails require a phone-verified channel.');
    }
  }

  if (opts.playlistId) {
    try {
      await yt.playlistItems.insert({
        part: ['snippet'],
        requestBody: {
          snippet: { playlistId: opts.playlistId, resourceId: { kind: 'youtube#video', videoId } },
        },
      });
      log.ok('added to playlist');
    } catch (err) {
      log.warn(`Playlist add failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return videoId;
}
