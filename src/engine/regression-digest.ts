// A short plain-words digest of a failed `regression` gate. Pure; no I/O.

const MARKER = 'this change breaks finished items (';
const HEADING = '# Regression failure (digest)';
const MAX_IDS = 10;
const ID = /^[A-Za-z0-9_:-]{1,100}$/;

export function regressionDigest(previousFailure?: string | null): string {
  if (previousFailure === undefined || previousFailure === null || previousFailure.trim() === '') return '';
  const at = previousFailure.indexOf(MARKER);
  if (at < 0) return '';
  const rest = previousFailure.slice(at + MARKER.length);
  const close = rest.indexOf(')');
  const list = close < 0 ? rest.split(/\r?\n/)[0] : rest.slice(0, close);
  const ids: string[] = [];
  for (const piece of list.split(',')) {
    const id = piece.trim();
    if (ID.test(id) && !ids.includes(id)) ids.push(id);
  }
  const lines = [HEADING];
  if (ids.length > 0) {
    const shown = ids.slice(0, MAX_IDS).join(', ');
    const more = ids.length > MAX_IDS ? `, and ${ids.length - MAX_IDS} more` : '';
    lines.push(`Broken finished items: ${shown}${more}`);
  }
  lines.push('The detail was cut short, so run `node --test test/` yourself to see which tests fail.');
  lines.push("Finished items' checks compare earlier output exactly: do not change text that existing code already produces for existing inputs, and put any new text behind a new optional input that existing callers do not pass.");
  return lines.join('\n');
}
