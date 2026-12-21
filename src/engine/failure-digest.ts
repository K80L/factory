// A short digest of why the previous builder attempt failed: the names of the
// failing tests. Pure and deterministic; no I/O.

const MAX_NAMES = 10;
const MAX_BULLET = 200;
const MAX_TOTAL = 1500;
const HEADING = '# Failing tests (digest)';

export function failureDigest(previousFailure?: string | null): string {
  if (previousFailure === undefined || previousFailure === null || previousFailure.trim() === '') return '';
  const names: string[] = [];
  const messages = new Map<string, string>();
  let current: string | null = null;
  let seeking = false;
  for (const raw of previousFailure.split(/\r?\n/)) {
    const line = raw.trimStart();
    let rest: string;
    if (line.startsWith('✖ ')) rest = line.slice(2);
    else if (line.startsWith('not ok ')) rest = line.slice(7);
    else {
      if (current !== null && seeking) {
        const text = line.trimEnd();
        let msg: string | undefined;
        if (text.startsWith('AssertionError') || text.startsWith('Error')) {
          const i = text.indexOf(': ');
          msg = i < 0 ? '' : text.slice(i + 2);
        } else if (text.startsWith('error:')) msg = text.slice(6);
        if (msg !== undefined) {
          seeking = false;
          msg = msg.trim();
          if (msg.length >= 2 && (msg[0] === '"' || msg[0] === "'") && msg.endsWith(msg[0])) msg = msg.slice(1, -1);
          msg = msg.trim().replace(/\s+/g, ' ').replaceAll('—', '-');
          if (msg !== '') messages.set(current, msg);
        }
      }
      continue;
    }
    const name = rest.trim().replace(/ \(\d+(?:\.\d+)?ms\)$/, '').trim().replaceAll('—', '-');
    if (name === '') {
      current = null;
      continue;
    }
    current = name;
    seeking = !messages.has(name);
    if (!names.includes(name)) names.push(name);
  }
  if (names.length === 0) return '';
  const lines = names.slice(0, MAX_NAMES).map((n) => (messages.has(n) ? `- ${n}: ${messages.get(n)}` : `- ${n}`).slice(0, MAX_BULLET));
  if (names.length > MAX_NAMES) lines.push(`- ... and ${names.length - MAX_NAMES} more`);
  return `${HEADING}\n${lines.join('\n')}`.slice(0, MAX_TOTAL);
}
