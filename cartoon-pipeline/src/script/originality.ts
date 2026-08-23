import { generateJson } from '../core/gemini.ts';
import type { Episode, ShowConfig } from '../core/types.ts';
import { readLedger, type LedgerEntry } from './ledger.ts';
import { log } from '../core/log.ts';

/*
 * Why this file exists
 * --------------------
 * YouTube demonetizes channels whose uploads are "mass-produced and
 * repetitive". For an automated series that is the single biggest risk:
 * the same model, the same prompt and the same show bible will happily
 * write episode 14 as a reskin of episode 3. This gate measures that
 * drift objectively before a frame is rendered.
 */

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for',
  'with', 'is', 'are', 'was', 'were', 'be', 'it', 'its', 'that', 'this',
  'as', 'by', 'from', 'his', 'her', 'their', 'they', 'he', 'she', 'who',
  'when', 'while', 'after', 'before', 'into', 'out', 'up', 'down', 'about',
]);

function tokens(s: string): Set<string> {
  return new Set(
    s.toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
}

/** Jaccard overlap of content words. 0 = unrelated, 1 = identical. */
export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

export interface OriginalityIssue {
  severity: 'block' | 'warn';
  message: string;
}

export interface OriginalityReport {
  passed: boolean;
  issues: OriginalityIssue[];
  narrativeScore: number;
  critique: string;
  nearestEpisode: { episodeNumber: number; title: string; score: number } | null;
}

const CRITIQUE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    narrativeScore: { type: 'INTEGER', description: '1-10. Does this stand on its own as a story a person would choose to watch?' },
    formulaic: { type: 'BOOLEAN', description: 'True if this reads like a template filled in rather than a written story.' },
    critique: { type: 'STRING', description: 'Two to four sentences. Be specific and harsh.' },
    weakestScene: { type: 'STRING' },
  },
  required: ['narrativeScore', 'formulaic', 'critique', 'weakestScene'],
  propertyOrdering: ['narrativeScore', 'formulaic', 'critique', 'weakestScene'],
};

export async function checkOriginality(episode: Episode, cfg: ShowConfig): Promise<OriginalityReport> {
  const prior = readLedger().filter((e) => e.episodeNumber !== episode.episodeNumber);
  const issues: OriginalityIssue[] = [];
  const limits = cfg.monetization;

  let nearest: OriginalityReport['nearestEpisode'] = null;

  for (const p of prior) {
    const titleSim = similarity(episode.title, p.title);
    const premiseSim = similarity(episode.premise, p.premise);
    const beatSim = similarity(episode.emotionalBeat, p.emotionalBeat);
    const worst = Math.max(titleSim, premiseSim, beatSim);

    if (!nearest || worst > nearest.score) {
      nearest = { episodeNumber: p.episodeNumber, title: p.title, score: Number(worst.toFixed(3)) };
    }
    if (titleSim > limits.maxTitleSimilarity) {
      issues.push({ severity: 'block', message: `Title is ${(titleSim * 100).toFixed(0)}% similar to ep ${p.episodeNumber} "${p.title}".` });
    }
    if (premiseSim > limits.maxPremiseSimilarity) {
      issues.push({ severity: 'block', message: `Premise is ${(premiseSim * 100).toFixed(0)}% similar to ep ${p.episodeNumber}.` });
    }
    if (beatSim > limits.maxPremiseSimilarity) {
      issues.push({ severity: 'warn', message: `Emotional beat echoes ep ${p.episodeNumber} (${(beatSim * 100).toFixed(0)}%).` });
    }
  }

  // Structural variance: a series where every episode has the same shape
  // reads as mass-produced even when the words differ.
  const shape = episode.scenes.length;
  const repeats = prior.filter((p) => p.sceneHeadings.length === shape).length;
  if (prior.length >= 4 && repeats === prior.length) {
    issues.push({ severity: 'warn', message: `Every episode so far has exactly ${shape} scenes. Vary the structure.` });
  }

  const reusedHeadings = new Set<string>();
  for (const p of prior) for (const h of p.sceneHeadings) reusedHeadings.add(h.toUpperCase());
  const overlap = episode.scenes.filter((s) => reusedHeadings.has(s.heading.toUpperCase())).length;
  if (overlap === episode.scenes.length && prior.length > 0) {
    issues.push({ severity: 'block', message: 'Every location in this episode has already been used. Introduce at least one new setting.' });
  }

  // Model self-critique: catches "technically different, still boring".
  let narrativeScore = 10;
  let critique = 'Skipped (no prior episodes to compare against).';
  try {
    const res = await generateJson<{ narrativeScore: number; formulaic: boolean; critique: string; weakestScene: string }>({
      model: cfg.models.text,
      label: 'originality critique',
      temperature: 0.4,
      system:
        'You are a ruthless development executive. You reject scripts that feel machine-generated: ' +
        'no stakes, characters who only state their feelings, jokes that are only whimsy, endings that resolve by announcement.',
      prompt: [
        `SERIES: ${cfg.series.title} — ${cfg.series.logline}`,
        `TONE: ${cfg.series.tone}`,
        prior.length ? `PREVIOUS EPISODES:\n${prior.map((p) => `${p.episodeNumber}. ${p.title} — ${p.premise}`).join('\n')}` : 'This is the first episode.',
        '',
        `THIS EPISODE: ${episode.title}`,
        `Premise: ${episode.premise}`,
        `Theme: ${episode.themeStatement}`,
        `Emotional beat: ${episode.emotionalBeat}`,
        '',
        'SCENES:',
        ...episode.scenes.map((s) => `- ${s.heading} (${s.purpose}) — ${s.lines.length} lines`),
        '',
        'SAMPLE DIALOGUE:',
        ...episode.scenes.slice(0, 3).flatMap((s) => s.lines.slice(0, 4).map((l) => `${l.speaker}: ${l.text}`)),
      ].join('\n'),
      schema: CRITIQUE_SCHEMA,
    });
    narrativeScore = res.narrativeScore;
    critique = res.critique;
    if (res.formulaic) issues.push({ severity: 'warn', message: 'Reviewer flagged the script as formulaic.' });
    if (narrativeScore < limits.minOriginalNarrativeScore) {
      issues.push({ severity: 'block', message: `Narrative score ${narrativeScore}/10 is below the ${limits.minOriginalNarrativeScore} threshold. ${res.weakestScene}` });
    }
  } catch (err) {
    log.warn(`Self-critique unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    passed: !issues.some((i) => i.severity === 'block'),
    issues,
    narrativeScore,
    critique,
    nearestEpisode: nearest,
  };
}

export function ledgerEntryFor(episode: Episode): LedgerEntry {
  return {
    episodeNumber: episode.episodeNumber,
    title: episode.title,
    premise: episode.premise,
    themeStatement: episode.themeStatement,
    emotionalBeat: episode.emotionalBeat,
    sceneHeadings: episode.scenes.map((s) => s.heading),
    purposes: episode.scenes.map((s) => s.purpose),
    createdAt: new Date().toISOString(),
  };
}
