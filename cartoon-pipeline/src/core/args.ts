/** Tiny flag parser: --ep 7 --force --topic "sea shanty" */
export interface Args {
  flags: Set<string>;
  values: Record<string, string>;
  positional: string[];
}

export function parseArgs(argv = process.argv.slice(2)): Args {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { values[key] = next; i++; }
    else flags.add(key);
  }
  return { flags, values, positional };
}

export function num(args: Args, key: string, fallback: number): number {
  const v = args.values[key];
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
}
