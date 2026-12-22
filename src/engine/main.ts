// Entry point the kernel runs (jailed) for every agent prompt.
// stdin: one JSON request; stdout: { "prompt": "..." }. See kernel/engine.ts.
import { builderPrompt, examinerPrompt, proposerPrompt, strengthenPrompt } from './prompts.ts';
import { projectBuilderPrompt, projectExaminerPrompt, projectProposerPrompt, projectStrengthenPrompt } from './project-prompts.ts';
import { plantedBugsBlock, withPlantedBugs } from './planted.ts';
import { loadRepeatedFailures, repeatedFailures, withRepeatedBlock } from './repeat-failures.ts';
import { engineChangeNotes } from './pinned.ts';
import type { TestFile } from './pinned.ts';
import { droppedProposals } from './dropped.ts';
import type { EventRow } from '../../kernel/db.ts';
import { survivorLessons } from './lessons.ts';
import type { CalibrationRow } from '../calibration.ts';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readdir, readFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { frozenClaims } from './frozen.ts';
import { withLiterals } from './literals.ts';
import { contractSizeGuide } from './size-guide.ts';
import { precisionAfterSizeGuide } from './precision.ts';
import { hotFiles } from './hot-files.ts';
import { repeatedTitles } from './repeats.ts';
import { withoutNullFields } from './null-fields.ts';
import { siblingFilterBlock } from './sibling-filters.ts';
import { failingClauses } from './failing-clauses.ts';
import { withContractChecklist } from './contract-checklist.ts';

export interface AnswerContext {
  events?: EventRow[];
  calibration?: CalibrationRow[];
  testFiles?: TestFile[];
  doneItems?: { id: string; text: string }[];
}

const HOW_TO_DECIDE = '\n\n# How to decide\n';

/** Puts `block` between the backlog list and "# How to decide". */
function withBlock(prompt: string, block: string): string {
  if (!block) return prompt;
  const at = prompt.lastIndexOf(HOW_TO_DECIDE);
  if (at < 0) return `${prompt}\n\n${block}`;
  return `${prompt.slice(0, at)}\n\n${block}${prompt.slice(at)}`;
}

/** Requests for another project carry `project` (see kernel/engine.ts). */
function answerForProject(req: any, ctx?: AnswerContext): { prompt: string } {
  const p = req.project;
  switch (req.op) {
    case 'builder':
    {
      const base = withContractChecklist(withPlantedBugs(withLiterals(projectBuilderPrompt(p, req.item, req.previousFailure ?? undefined), req.item), plantedBugsBlock()), req.item);
      const repeated = req.attempt >= 3 && req.item?.id ? repeatedFailures(loadRepeatedFailures(String(req.item.id))) : '';
      return { prompt: withRepeatedBlock(base, repeated, req.item?.body) };
    }
    case 'proposer':
    {
      const items = (Array.isArray(req.items) ? req.items : []).filter((i: any) => i && typeof i === 'object');
      return {
        prompt: withBlock(
          projectProposerPrompt(p, req.charter, items, req.snapshotDb),
          droppedProposals(ctx?.events ?? [], items.map((i: any) => i.id), p.name),
        ) + repeatsSection(req),
      };
    }
    case 'examiner':
      return { prompt: projectExaminerPrompt(p, req.itemText, req.outPath) + (req.feedback ? `\n\n# Your previous attempt was rejected\n${req.feedback}` : '') };
    case 'strengthen':
      return { prompt: projectStrengthenPrompt(p, req.itemText, req.currentChecks, req.survivors, req.subject, req.outPath, req.score) };
    default:
      throw new Error(`unknown op: ${req?.op}`);
  }
}

/** The kernel's v1 scorecard, when it sends one (factory proposer only). */
function scorecardBlock(card: unknown): string {
  if (typeof card !== 'string' || !card) return '';
  return `\n\n# The v1 scorecard (npm run scorecard)\nThe factory is judged by how well it builds other projects. Prefer items that move a failing line below, and say in the rationale which one.\n${card}`;
}

/** Adds the survivor lessons right after the item text, before any feedback. */
function withLessons(prompt: string, itemText: string, ctx?: AnswerContext): string {
  const lessons = survivorLessons(ctx?.calibration ?? []);
  if (!lessons) return prompt;
  const head = `# Backlog item\n${itemText}`;
  const at = prompt.indexOf(head);
  if (at < 0) return `${prompt}\n\n${lessons}`;
  const end = at + head.length;
  return `${prompt.slice(0, end)}\n\n${lessons}${prompt.slice(end)}`;
}

/** Full text of the done items' backlog files. Unreadable files are skipped. */
function doneItemTexts(req: any, ctx?: AnswerContext): { id: string; text: string }[] {
  if (ctx?.doneItems) return ctx.doneItems;
  const root = process.env.FACTORY_ROOT;
  if (!root) return [];
  const out: { id: string; text: string }[] = [];
  try {
    const dir = path.join(root, 'backlog');
    const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    for (const it of Array.isArray(req.items) ? req.items : []) {
      if (it?.status !== 'done') continue;
      const id = String(it.id);
      const file = files.find((f) => f.startsWith(`${id}-`));
      if (!file) continue;
      try {
        out.push({ id, text: readFileSync(path.join(dir, file), 'utf8') });
      } catch {}
    }
  } catch {}
  return out;
}

function frozenSection(req: any, ctx?: AnswerContext): string {
  const block = frozenClaims(doneItemTexts(req, ctx));
  return block ? `\n\n${block}` : '';
}

function sizeSection(req: any): string {
  try {
    const root = process.env.FACTORY_ROOT;
    if (!root || !Array.isArray(req.items)) return '';
    const dir = path.join(root, 'backlog');
    const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    const items: { id: string; status: string; text: string }[] = [];
    for (const it of req.items) {
      const id = String(it?.id);
      const file = files.find((f) => f.startsWith(`${id}-`));
      if (!file || typeof it.status !== 'string') continue;
      try {
        items.push({ id, status: it.status, text: readFileSync(path.join(dir, file), 'utf8') });
      } catch {}
    }
    return [contractSizeGuide(items), hotFiles(items)].filter(Boolean).map((b) => `\n\n${b}`).join('');
  } catch {
    return '';
  }
}

function repeatsSection(req: any): string {
  const block = repeatedTitles(req.items);
  return block ? `\n\n${block}` : '';
}

export function answer(rawReq: any, ctx?: AnswerContext): { prompt: string } {
  const req = withoutNullFields(rawReq);
  if (req?.project) return answerForProject(req, ctx);
  switch (req?.op) {
    case 'builder':
    {
      const notes = engineChangeNotes(`${req.item?.title ?? ''}\n${req.item?.body ?? ''}`, ctx?.testFiles ?? []);
      const planted = plantedBugsBlock();
      const repeated = req.attempt >= 3 && req.item?.id ? repeatedFailures(loadRepeatedFailures(String(req.item.id))) : '';
      const base = withPlantedBugs(withLiterals(builderPrompt(req.item, req.previousFailure, repeated), req.item), notes ? `${notes}\n\n${planted}` : planted);
      const siblings = process.env.FACTORY_ROOT ? siblingFilterBlock(`${req.item?.title ?? ''}\n${req.item?.body ?? ''}`, process.env.FACTORY_ROOT) : '';
      const head = `# Backlog item ${req.item?.id}: ${req.item?.title}\n\n${req.item?.body}`;
      const extra = [siblings, failingClauses(req.item?.body, req.previousFailure)].filter(Boolean).join('\n\n');
      const at = extra ? base.indexOf(head) : -1;
      if (at < 0) return { prompt: withContractChecklist(base, req.item) };
      const end = at + head.length;
      return { prompt: withContractChecklist(`${base.slice(0, end)}\n\n${extra}${base.slice(end)}`, req.item) };
    }
    case 'proposer':
    {
      const size = sizeSection(req);
      return {
        prompt: withBlock(
          proposerPrompt(req.charter, req.items, req.snapshotDb),
          droppedProposals(ctx?.events ?? [], (req.items ?? []).map((i: any) => i.id)),
        ) + frozenSection(req, ctx) + size + precisionAfterSizeGuide(size) + repeatsSection(req) + scorecardBlock(req.scorecard),
      };
    }
    case 'examiner':
      return { prompt: withLessons(examinerPrompt(req.itemText, req.outPath), req.itemText, ctx) + (req.feedback ? `\n\n# Your previous attempt was rejected\n${req.feedback}` : '') };
    case 'strengthen':
      return { prompt: strengthenPrompt(req.itemText, req.currentChecks, req.survivors, req.subject, req.outPath, req.score) };
    default:
      throw new Error(`unknown op: ${req?.op}`);
  }
}

/**
 * Reads proposal and item_added events from FACTORY_DB. Any problem (kernel
 * not found, DB missing or unreadable) gives no events, never an error.
 */
export async function loadProposalEvents(env: Record<string, string | undefined> = process.env): Promise<EventRow[]> {
  const dbFile = env.FACTORY_DB;
  if (!dbFile) return [];
  try {
    const root = env.FACTORY_ROOT;
    const url = root ? pathToFileURL(path.join(root, 'kernel', 'db.ts')).href : new URL('../../kernel/db.ts', import.meta.url).href;
    const { FactoryDb } = await import(url);
    const db = new FactoryDb(dbFile, { readOnly: true });
    try {
      return [...db.recentEvents(1000, undefined, 'proposal'), ...db.recentEvents(1000, undefined, 'item_added')];
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** `*.test.ts` files in FACTORY_ROOT/test. Any problem gives none. */
export async function loadTestFiles(env: Record<string, string | undefined> = process.env): Promise<TestFile[]> {
  try {
    const dir = env.FACTORY_ROOT ? path.join(env.FACTORY_ROOT, 'test') : fileURLToPath(new URL('../../test', import.meta.url));
    const out: TestFile[] = [];
    for (const name of (await readdir(dir)).sort()) {
      if (name.endsWith('.test.ts')) out.push({ name, text: await readFile(path.join(dir, name), 'utf8') });
    }
    return out;
  } catch {
    return [];
  }
}

/** Up to 200 recent calibration events from FACTORY_DB, ascending. Any problem gives none. */
export async function loadCalibration(env: Record<string, string | undefined> = process.env): Promise<CalibrationRow[]> {
  const dbFile = env.FACTORY_DB;
  if (!dbFile) return [];
  try {
    const root = env.FACTORY_ROOT;
    const url = root ? pathToFileURL(path.join(root, 'kernel', 'db.ts')).href : new URL('../../kernel/db.ts', import.meta.url).href;
    const { FactoryDb } = await import(url);
    const db = new FactoryDb(dbFile, { readOnly: true });
    try {
      return db.recentEvents(200, undefined, 'calibration').reverse();
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

if (import.meta.main) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', async () => {
    try {
      const req = JSON.parse(input);
      const ctx: AnswerContext = {};
      if (req?.op === 'proposer') ctx.events = await loadProposalEvents();
      if (req?.op === 'builder' && !req.project) ctx.testFiles = await loadTestFiles();
      if (req?.op === 'examiner' && !req.project) ctx.calibration = await loadCalibration();
      process.stdout.write(JSON.stringify(answer(req, ctx)));
    } catch (e) {
      process.stderr.write(`${(e as Error).message}\n`);
      process.exit(1);
    }
  });
}
