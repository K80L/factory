// Give a stuck or parked item fresh attempts, after you've fixed why it failed
// (the item text, its hidden checks, or the kernel).
//   npm run retry -- 011            one of the factory's own items (or factory:011)
//   npm run retry -- cookbook:001   another project's item
//
// Its old failures stay in the database but stop counting as attempts
// (state `retry_after:<key>` = the item's last job id), its `parked:` key is
// cleared, and if it counted toward the proposal halt, that count is taken back.
// A running factory picks the item up on its next round.
import fs from 'node:fs';
import { config } from './config.ts';
import { FactoryDb } from './db.ts';
import { itemStatus, loadBacklog } from './backlog.ts';
import { fromFile, itemKey, readProjectFile, selfProject, stateKey, type Project } from './project.ts';
import { tag } from './selfbacklog.ts';

const fail = (msg: string): never => {
  console.error(`retry: ${msg}`);
  process.exit(1);
};

const arg = process.argv[2];
if (!arg || process.argv.length > 3) fail('usage: npm run retry -- <item id>   (another project\'s item: <project>:<id>)');

const colon = arg.indexOf(':');
let p: Project = selfProject();
if (colon >= 0 && arg.slice(0, colon) !== 'factory') {
  const name = arg.slice(0, colon);
  try {
    p = fromFile(readProjectFile(name));
  } catch (e) {
    fail(`no registered project "${name}": ${(e as Error).message}`);
  }
}
const id = colon >= 0 ? arg.slice(colon + 1) : arg;
const item = loadBacklog(p.backlogDir, p.holdoutDir).find((i) => i.id === id);
if (!item) fail(`no item ${id} in ${p.backlogDir}`);

if (!fs.existsSync(config.dbPath)) fail(`no factory database at ${config.dbPath}; nothing has run yet`);
const db = new FactoryDb(config.dbPath);
const key = itemKey(p, item!);
const st = itemStatus(db, item!, config.maxAttempts, key);
if (st !== 'stuck' && st !== 'parked') fail(`item ${key} is ${st}; only stuck or parked items can be retried`);

const after = db.jobsForItem(key).at(-1)?.id ?? 0;
db.setState(`retry_after:${key}`, after);
db.setState(`parked:${key}`, null);
const streakKey = stateKey(p, 'proposal_streak');
// Take back its count only if it was made since the streak was last zeroed (a merge or --reset-proposals).
const counted = db.recentEvents(1, undefined, 'proposal_streak', key)[0];
// Databases from before proposal_streak_reset existed: fall back to the last --reset-proposals.
const reset = Number(db.getState(stateKey(p, 'proposal_streak_reset')) ?? db.recentEvents(1, undefined, 'proposals_reset')[0]?.ts ?? 0);
if (db.getState(`streak_counted:${key}`) && counted && counted.ts > reset) {
  db.setState(streakKey, Math.max(0, Number(db.getState(streakKey) ?? 0) - 1));
}
db.setState(`streak_counted:${key}`, null);
db.event('item_retried', { item: key, was: st, after, ...tag(p) });
console.log(`item ${key} (${item!.title}) was ${st}; it gets ${config.maxAttempts} fresh attempts.`);
const streak = Number(db.getState(streakKey) ?? 0);
if (streak) console.log(`proposal streak is now ${streak} (proposing halts at ${config.proposalHaltStreak}).`);
db.close();
