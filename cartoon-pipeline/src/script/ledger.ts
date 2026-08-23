import { LEDGER, readJson, writeJson, exists } from '../core/paths.ts';

/** One row per produced episode. This is what stops the series repeating itself. */
export interface LedgerEntry {
  episodeNumber: number;
  title: string;
  premise: string;
  themeStatement: string;
  emotionalBeat: string;
  sceneHeadings: string[];
  purposes: string[];
  createdAt: string;
  videoId?: string;
  publishedAt?: string;
}

export function readLedger(): LedgerEntry[] {
  if (!exists(LEDGER)) return [];
  return readJson<LedgerEntry[]>(LEDGER);
}

export function writeLedger(entries: LedgerEntry[]): void {
  writeJson(LEDGER, entries);
}

export function upsertLedger(entry: LedgerEntry): void {
  const all = readLedger().filter((e) => e.episodeNumber !== entry.episodeNumber);
  all.push(entry);
  all.sort((a, b) => a.episodeNumber - b.episodeNumber);
  writeLedger(all);
}

export function nextEpisodeNumber(): number {
  const all = readLedger();
  return all.length === 0 ? 1 : Math.max(...all.map((e) => e.episodeNumber)) + 1;
}
