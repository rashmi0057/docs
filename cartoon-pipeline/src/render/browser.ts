import fs from 'node:fs';
import { log } from '../core/log.ts';

/*
 * Remotion downloads its own Chrome Headless Shell on first render. That is
 * fine on a laptop and a problem in CI or a sandbox with a network
 * allowlist, so an existing Chromium is used when one is already present.
 */

const CANDIDATES = [
  process.env.REMOTION_BROWSER_EXECUTABLE,
  process.env.CHROME_PATH,
  process.env.PUPPETEER_EXECUTABLE_PATH,
  '/opt/pw-browsers/chromium_headless_shell-1194/chrome-linux/headless_shell',
  '/opt/pw-browsers/chromium/chrome-linux/headless_shell',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

let cached: string | null | undefined;

/** Returns a browser path, or null to let Remotion manage its own. */
export function findBrowser(): string | null {
  if (cached !== undefined) return cached;

  // A glob for the Playwright layout, whose version suffix changes.
  const pwRoot = '/opt/pw-browsers';
  const extra: string[] = [];
  try {
    for (const dir of fs.readdirSync(pwRoot)) {
      if (dir.startsWith('chromium')) {
        extra.push(`${pwRoot}/${dir}/chrome-linux/headless_shell`, `${pwRoot}/${dir}/chrome-linux/chrome`);
      }
    }
  } catch { /* not a Playwright environment */ }

  for (const c of [...CANDIDATES, ...extra]) {
    if (c && fs.existsSync(c)) {
      log.dim(`using the Chromium already on this machine: ${c}`);
      return (cached = c);
    }
  }
  return (cached = null);
}
