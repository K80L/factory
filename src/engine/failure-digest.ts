// A short digest of why the previous builder attempt failed: the names of the
// failing tests. Pure and deterministic; no I/O.

const MAX_NAMES = 10;
const MAX_BULLET = 200;
const MAX_TOTAL = 1500;
const HEADING = '# Failing tests (digest)';

export function failureDigest(previousFailure?: string): string {
  if (previousFailure === undefined || previousFailure.trim() === '') return '';
  const names: string[] = [];
  for (const raw of previousFailure.split(/\r?\n/)) {
    const line = raw.trimStart();
    let rest: string;
    if (line.startsWith('✖ ')) rest = line.slice(2);
    else if (line.startsWith('not ok ')) rest = line.slice(7);
    else continue;
    const name = rest.trim().replace(/ \(\d+(?:\.\d+)?ms\)$/, '').trim().replaceAll('—', '-');
    if (name === '' || names.includes(name)) continue;
    names.push(name);
  }
  if (names.length === 0) return '';
  const lines = names.slice(0, MAX_NAMES).map((n) => `- ${n}`.slice(0, MAX_BULLET));
  if (names.length > MAX_NAMES) lines.push(`- ... and ${names.length - MAX_NAMES} more`);
  return `${HEADING}\n${lines.join('\n')}`.slice(0, MAX_TOTAL);
}
