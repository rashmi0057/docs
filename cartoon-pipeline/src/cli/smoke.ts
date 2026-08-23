import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { loadConfig } from '../core/config.ts';
import { log } from '../core/log.ts';
import { ep, rigDir, writeJson, ensureDir, ASSETS } from '../core/paths.ts';
import { writeWav } from '../core/wav.ts';
import { estimateMouthCues, estimateWords } from '../lipsync/index.ts';
import { buildTimeline } from '../build/timeline.ts';
import { renderEpisode } from '../render/render.ts';
import { EMOTIONS, VISEMES, type Episode, type RigAsset, type VoiceClip } from '../core/types.ts';

/*
 * `npm run smoke` — proves the render path works without spending a token.
 *
 * Generates placeholder art with sharp and a tone-based voice track, runs it
 * through the real timeline builder and the real Remotion renderer, and
 * produces a short MP4. If this passes, everything downstream of the Gemini
 * calls is wired correctly.
 */

const EP = 999;

async function solid(w: number, h: number, color: string): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 4, background: color } }).png().toBuffer();
}

async function svg(markup: string): Promise<Buffer> {
  return sharp(Buffer.from(markup)).png().toBuffer();
}

async function makeRig(id: string, hue: number): Promise<void> {
  const dir = rigDir(id);
  const bodies: Record<string, string> = {};

  for (const emotion of EMOTIONS) {
    const tilt = EMOTIONS.indexOf(emotion) * 2 - 7;
    const body = await svg(`
      <svg xmlns="http://www.w3.org/2000/svg" width="420" height="900">
        <g transform="rotate(${tilt} 210 850)">
          <ellipse cx="210" cy="620" rx="130" ry="200" fill="hsl(${hue},55%,52%)"/>
          <circle cx="210" cy="330" r="150" fill="hsl(${hue},45%,72%)"/>
          <rect x="150" y="800" width="50" height="90" rx="18" fill="hsl(${hue},60%,32%)"/>
          <rect x="225" y="800" width="50" height="90" rx="18" fill="hsl(${hue},60%,32%)"/>
        </g>
      </svg>`);
    bodies[emotion] = path.join(dir, `body-${emotion}.png`);
    fs.writeFileSync(bodies[emotion]!, body);
  }

  const mouths: Partial<Record<string, string>> = {};
  for (const v of VISEMES) {
    const open = { A: 2, X: 3, B: 8, G: 9, F: 12, E: 18, C: 24, H: 26, D: 36 }[v] ?? 10;
    const file = path.join(dir, `mouth-${v}.png`);
    fs.writeFileSync(file, await svg(`
      <svg xmlns="http://www.w3.org/2000/svg" width="90" height="60">
        <ellipse cx="45" cy="30" rx="${18 + open / 3}" ry="${open}" fill="#5A2233"/>
      </svg>`));
    mouths[v] = file;
  }

  const eyesOpen = path.join(dir, 'eyes-open.png');
  const eyesClosed = path.join(dir, 'eyes-closed.png');
  fs.writeFileSync(eyesOpen, await svg(`
    <svg xmlns="http://www.w3.org/2000/svg" width="200" height="70">
      <circle cx="55" cy="35" r="24" fill="#fff"/><circle cx="55" cy="35" r="11" fill="#1B1B22"/>
      <circle cx="145" cy="35" r="24" fill="#fff"/><circle cx="145" cy="35" r="11" fill="#1B1B22"/>
    </svg>`));
  fs.writeFileSync(eyesClosed, await svg(`
    <svg xmlns="http://www.w3.org/2000/svg" width="200" height="70">
      <path d="M31 35 q24 14 48 0" stroke="#1B1B22" stroke-width="7" fill="none" stroke-linecap="round"/>
      <path d="M121 35 q24 14 48 0" stroke="#1B1B22" stroke-width="7" fill="none" stroke-linecap="round"/>
    </svg>`));

  const rig: RigAsset = {
    characterId: id,
    bodies,
    mouths: mouths as RigAsset['mouths'],
    eyesOpen,
    eyesClosed,
    anchors: { mouth: { x: 0.5, y: 0.42, scale: 0.2 }, eyes: { x: 0.5, y: 0.34, scale: 0.42 } },
  };
  writeJson(path.join(dir, 'rig.json'), rig);
  writeJson(path.join(dir, 'anchors.json'), rig.anchors);
}

/** A short vowel-ish tone, so the render has real audio to mix and duck. */
function tone(seconds: number, hz: number): Buffer {
  const rate = 24_000;
  const n = Math.round(seconds * rate);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t * 12) * Math.min(1, (seconds - t) * 12);
    // Two partials plus a slow warble reads as speech-shaped rather than a beep.
    const s = (Math.sin(2 * Math.PI * hz * t) * 0.6 + Math.sin(2 * Math.PI * hz * 2.1 * t) * 0.25)
      * (0.7 + 0.3 * Math.sin(2 * Math.PI * 5.5 * t)) * env * 8000;
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s))), i * 2);
  }
  return buf;
}

async function main() {
  const cfg = loadConfig();
  log.step('Building synthetic assets');

  const cast = cfg.characters.slice(0, 2);
  for (let i = 0; i < cast.length; i++) await makeRig(cast[i]!.id, 20 + i * 165);
  log.ok(`${cast.length} placeholder rigs`);

  const episode: Episode = {
    episodeNumber: EP,
    title: 'Smoke Test',
    logline: 'A render-path check.',
    premise: 'Two placeholders talk to prove the pipeline works.',
    themeStatement: 'Wiring should be verified, not assumed.',
    emotionalBeat: 'The renderer gains confidence.',
    scenes: [
      {
        id: 's1', act: 1, heading: 'INT. TEST STAGE - DAY',
        background: 'A flat test stage.', staging: cast.map((c) => c.id),
        shot: 'two-shot', motion: 'puppet', veoPrompt: null, camera: 'push-in',
        timeOfDay: 'day', purpose: 'Prove puppets, audio and captions line up.',
        wordlessSeconds: 0, transitionOut: 'fade',
        lines: [
          { speaker: cast[0]!.id, text: 'Well, this had better work the first time.', emotion: 'smug', sfxBefore: null, holdAfter: 0.3 },
          { speaker: cast[1]!.id, text: 'It never does! But I admire the optimism.', emotion: 'happy', sfxBefore: null, holdAfter: 0.5 },
          { speaker: cast[0]!.id, text: 'Mouths move. Captions land. Good enough.', emotion: 'neutral', sfxBefore: null, holdAfter: 0.4 },
        ],
      },
      {
        id: 's2', act: 1, heading: 'EXT. TEST STAGE - NIGHT',
        background: 'The same stage after dark.', staging: [cast[0]!.id],
        shot: 'close', motion: 'puppet', veoPrompt: null, camera: 'pan-right',
        timeOfDay: 'night', purpose: 'Prove the camera move and the night tint.',
        wordlessSeconds: 0, transitionOut: 'cut',
        lines: [
          { speaker: cast[0]!.id, text: 'And it still holds up in the dark.', emotion: 'thinking', sfxBefore: null, holdAfter: 0.6 },
        ],
      },
    ],
  };
  writeJson(ep.script(EP), episode);

  const bgDir = ep.backgrounds(EP);
  const backgrounds: Record<string, string> = {};
  for (const [i, scene] of episode.scenes.entries()) {
    const file = path.join(bgDir, `plate-${scene.id}.png`);
    fs.writeFileSync(file, await solid(2400, 1350, i === 0 ? '#79A9B5' : '#243247'));
    backgrounds[scene.id] = file;
  }
  writeJson(path.join(ep.root(EP), 'backgrounds.json'), backgrounds);
  log.ok(`${episode.scenes.length} placeholder plates`);

  const voiceDir = ep.voice(EP);
  const clips: VoiceClip[] = [];
  for (const scene of episode.scenes) {
    scene.lines.forEach((line, lineIndex) => {
      const seconds = Math.max(1.2, line.text.split(/\s+/).length / 2.6) + line.holdAfter;
      const file = path.join(voiceDir, `${scene.id}-${String(lineIndex).padStart(3, '0')}.wav`);
      writeWav(file, tone(seconds, line.speaker === cast[0]!.id ? 130 : 210));
      clips.push({
        sceneId: scene.id, lineIndex, speaker: line.speaker, text: line.text, file,
        durationSec: seconds,
        mouthCues: estimateMouthCues(line.text, seconds - line.holdAfter),
        words: estimateWords(line.text, seconds - line.holdAfter),
      });
    });
  }
  writeJson(path.join(voiceDir, 'clips.json'), clips);
  log.ok(`${clips.length} placeholder voice clips`);

  ensureDir(path.join(ASSETS, 'music'));

  log.step('Building the timeline');
  const timeline = buildTimeline({ episode, cfg, clips, backgrounds, veoClips: {} });

  log.step('Rendering');
  const out = await renderEpisode({ episodeNumber: EP, timeline, force: true, chunkSeconds: 30 });

  const mb = fs.statSync(out).size / 1024 / 1024;
  log.ok(`smoke test passed — ${out} (${mb.toFixed(1)} MB)`);
}

main().catch((e) => { log.err(e instanceof Error ? e.stack ?? e.message : String(e)); process.exit(1); });
