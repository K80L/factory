// Machine roles: which projects this machine's factory runs.
//
// ~/.factory/machine.json (FACTORY_MACHINE_FILE), on each machine:
//   { "name": "studio", "self": true,  "projects": ["cookbook"] }
//   { "name": "air",    "self": false, "projects": ["my-other-app"] }
// "self": whether this machine works on the factory itself. "projects": the
// other projects it runs, or "all". No file means the old behaviour: everything.
//
// Each running factory records its role as a claim in the private repo
// (private/machines/<name>.json), which sync shares. A factory refuses to start
// if another machine already claims the factory or one of its projects, so two
// machines never work on the same thing. A claim is released when that factory
// stops; a stale one (crashed, unplugged) can be removed by hand or with
// `npm run factory -- --take-over`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.ts';

export interface MachineRole {
  name: string;
  self: boolean;
  projects: string[] | 'all';
  /** Whether a machine.json exists (otherwise this is the run-everything default). */
  configured: boolean;
}

export interface Claim {
  machine: string;
  host: string;
  self: boolean;
  projects: string[] | 'all';
  pid: number;
  since: string;
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function machineRole(file = config.machineFile): MachineRole {
  const host = os.hostname().split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40) || 'machine';
  if (!fs.existsSync(file)) return { name: host, self: true, projects: 'all', configured: false };
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: not valid JSON (${(e as Error).message})`);
  }
  const name = o.name === undefined ? host : o.name;
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error(`${file}: "name" must be lowercase letters, digits and dashes`);
  if (o.self !== undefined && typeof o.self !== 'boolean') throw new Error(`${file}: "self" must be true or false`);
  const projects = o.projects === undefined ? [] : o.projects;
  if (projects !== 'all' && !(Array.isArray(projects) && projects.every((x) => typeof x === 'string'))) {
    throw new Error(`${file}: "projects" must be a list of project names, or "all"`);
  }
  return { name, self: o.self !== false, projects: projects as string[] | 'all', configured: true };
}

/** Does this role run the project with this name ("factory" is the factory itself)? */
export function runs(role: { self: boolean; projects: string[] | 'all' }, name: string, self: boolean): boolean {
  return self ? role.self : role.projects === 'all' || role.projects.includes(name);
}

const claimsDir = () => path.join(config.privateDir, 'machines');

export function readClaims(): Claim[] {
  const dir = claimsDir();
  if (!fs.existsSync(dir)) return [];
  const out: Claim[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    } catch {}
  }
  return out;
}

/**
 * What another machine's claim overlaps with this role, given the names of the
 * registered projects (to expand "all"). Empty if nothing.
 */
export function overlap(role: MachineRole, claim: Claim, projectNames: string[]): string[] {
  const out: string[] = [];
  if (role.self && claim.self) out.push('factory');
  for (const n of projectNames) if (runs(role, n, false) && runs(claim, n, false)) out.push(n);
  return out;
}

/** Claims by other machines that overlap this role: [machine, what][]. */
export function conflicts(role: MachineRole, projectNames: string[]): { machine: string; host: string; since: string; what: string[] }[] {
  return readClaims()
    .filter((c) => c.machine !== role.name)
    .map((c) => ({ machine: c.machine, host: c.host, since: c.since, what: overlap(role, c, projectNames) }))
    .filter((c) => c.what.length > 0);
}

/** Records (or with null, removes) this machine's claim. Only with a private repo; returns whether it did. */
export function writeClaim(role: MachineRole, claim: boolean): boolean {
  if (!fs.existsSync(path.join(config.privateDir, '.git'))) return false;
  const f = path.join(claimsDir(), `${role.name}.json`);
  if (!claim) {
    fs.rmSync(f, { force: true });
    return true;
  }
  fs.mkdirSync(claimsDir(), { recursive: true });
  const c: Claim = {
    machine: role.name,
    host: os.hostname().split('.')[0],
    self: role.self,
    projects: role.projects,
    pid: process.pid,
    since: new Date().toISOString(),
  };
  fs.writeFileSync(f, JSON.stringify(c, null, 2) + '\n');
  return true;
}

/** Removes another machine's claim (after a crash). */
export function dropClaim(machine: string): void {
  fs.rmSync(path.join(claimsDir(), `${machine}.json`), { force: true });
}

export function describeRole(r: MachineRole): string {
  const parts = [r.self ? 'the factory itself' : null, r.projects === 'all' ? 'all projects' : r.projects.length ? r.projects.join(', ') : null].filter(Boolean);
  return `${r.name}: ${parts.length ? parts.join(' + ') : 'nothing'}${r.configured ? '' : ' (no machine.json: runs everything)'}`;
}
