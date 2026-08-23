import path from 'node:path';
import { log, progress } from '../core/log.ts';
import { ep, exists, writeJson, readJson } from '../core/paths.ts';
import { speakerVoice } from '../core/config.ts';
import { wavDuration } from '../core/wav.ts';
import { lipsync } from '../lipsync/index.ts';
import type { Episode, ShowConfig, VoiceClip } from '../core/types.ts';

export function voiceManifestPath(n: number): string {
  return path.join(ep.voice(n), 'clips.json');
}

/**
 * Records every line of the episode to its own WAV and derives mouth cues.
 * Per-line files (rather than one long track) are what make the timeline
 * frame-accurate: each Remotion <Audio> starts exactly at its line's frame.
 */
export async function recordEpisode(
  episode: Episode,
  cfg: ShowConfig,
  opts: { force?: boolean } = {},
): Promise<VoiceClip[]> {
  const dir = ep.voice(episode.episodeNumber);
  const manifest = voiceManifestPath(episode.episodeNumber);

  if (exists(manifest) && !opts.force) {
    const cached = readJson<VoiceClip[]>(manifest);
    log.dim(`${cached.length} lines already recorded (--force to redo)`);
    return cached;
  }

  const jobs = episode.scenes.flatMap((scene) =>
    scene.lines.map((line, lineIndex) => ({ scene, line, lineIndex })),
  );

  log.step(`Recording ${jobs.length} lines of dialogue`);
  const bar = progress('lines', jobs.length);
  const providers = new Map<string, number>();
  const sources = new Map<string, number>();
  const clips: VoiceClip[] = [];

  for (const { scene, line, lineIndex } of jobs) {
    const character = speakerVoice(line.speaker);
    const file = path.join(dir, `${scene.id}-${String(lineIndex).padStart(3, '0')}.wav`);

    if (!exists(file) || opts.force) {
      // Emotion is folded into the performance direction so the same voice
      // reads angry and worried differently.
      const emotionNote = line.emotion === 'neutral' ? '' : ` Perform this ${line.emotion}.`;
      const { speakLine } = await import('./tts.ts');
      const provider = await speakLine({
        text: line.text,
        character: {
          ...character,
          voice: { ...character.voice, styleDirection: character.voice.styleDirection + emotionNote },
        },
        model: cfg.models.tts,
        holdAfter: line.holdAfter,
        outFile: file,
      });
      providers.set(provider, (providers.get(provider) ?? 0) + 1);
    }

    const durationSec = wavDuration(file);
    const sync = await lipsync(file, line.text, durationSec);
    sources.set(sync.source, (sources.get(sync.source) ?? 0) + 1);

    clips.push({
      sceneId: scene.id,
      lineIndex,
      speaker: line.speaker,
      text: line.text,
      file,
      durationSec,
      mouthCues: sync.mouthCues,
      words: sync.words,
    });
    bar.tick(`${line.speaker}: ${line.text.slice(0, 30)}`);
  }

  writeJson(manifest, clips);

  const total = clips.reduce((n, c) => n + c.durationSec, 0);
  log.ok(`${clips.length} lines, ${(total / 60).toFixed(1)} min of dialogue`);
  if (providers.size) log.dim(`voices: ${[...providers].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  if (sources.size) log.dim(`lip-sync: ${[...sources].map(([k, v]) => `${k} ${v}`).join(', ')}`);
  return clips;
}
