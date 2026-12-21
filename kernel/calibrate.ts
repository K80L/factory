// How strong are an item's hidden checks? Plant bugs in the code the builder
// added or changed (kernel/mutate.ts) and count how many the checks catch.
import fs from 'node:fs';
import path from 'node:path';
import { changedLines } from './git.ts';
import { runHoldout } from './gates.ts';
import { applyMutant, describeMutant, findMutants, sample, type Mutant } from './mutate.ts';

export interface Calibration {
  baselineOk: boolean; // the unmutated code passes the checks (otherwise the score means nothing)
  total: number;
  killed: number;
  score: number; // killed / total; 1 when there was nothing to mutate
  survivors: string[]; // human-readable descriptions of planted bugs nobody caught
  ms: number;
}

/**
 * Files bugs can be planted in: JavaScript and TypeScript source, not tests.
 * In the factory's own repo, only src/. Other languages aren't measured yet.
 */
export function mutableFiles(files: string[], self = true): string[] {
  return files.filter(
    (f) =>
      (self ? f.startsWith('src/') : !/(^|\/)(node_modules|dist|build|vendor|__tests__|tests?)\//.test(f)) &&
      /\.(ts|js|mjs|cjs|mts|cts)$/.test(f) &&
      !/\.(test|spec)\.[a-z]+$/.test(f) &&
      !/\.d\.ts$/.test(f),
  );
}

export async function calibrate(
  dir: string,
  holdout: string[],
  opts: {
    max: number;
    seed: number;
    files?: string[];
    base?: string;
    self?: boolean;
    /** Only plant bugs on these lines (file → line numbers); by default, the lines the job added or changed. Files given in `files` without an entry here: every line. */
    lines?: Map<string, Set<number>>;
    onMutant?: (m: Mutant, killed: boolean) => void;
  },
): Promise<Calibration> {
  const t = Date.now();
  const baseline = await runHoldout(dir, holdout);
  if (!baseline.ok) return { baselineOk: false, total: 0, killed: 0, score: 0, survivors: [], ms: Date.now() - t };
  // Bugs go only where the job wrote code: the item's checks are about its own change,
  // not about older code that happens to share a file with it. Files and lines both come
  // from one diff, so they name files the same way.
  const lines = opts.lines ?? (opts.files ? new Map<string, Set<number>>() : await changedLines(dir, opts.base ?? 'main'));
  const files = opts.files ?? mutableFiles([...lines.keys()], opts.self ?? true);
  const sources = new Map<string, string>();
  const all: Mutant[] = [];
  for (const f of files) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) continue;
    const src = fs.readFileSync(p, 'utf8');
    sources.set(f, src);
    const only = lines.get(f);
    all.push(...findMutants(f, src).filter((m) => !only || only.has(m.line)));
  }
  const chosen = sample(all, opts.max, opts.seed);
  let killed = 0;
  const survivors: string[] = [];
  for (const m of chosen) {
    const p = path.join(dir, m.file);
    const original = sources.get(m.file)!;
    let caught: boolean;
    try {
      fs.writeFileSync(p, applyMutant(original, m));
      const r = await runHoldout(dir, holdout, 60_000);
      caught = !r.ok;
    } finally {
      fs.writeFileSync(p, original);
    }
    if (caught) killed++;
    else survivors.push(describeMutant(m, original));
    opts.onMutant?.(m, caught);
  }
  return {
    baselineOk: true,
    total: chosen.length,
    killed,
    score: chosen.length ? killed / chosen.length : 1,
    survivors,
    ms: Date.now() - t,
  };
}
