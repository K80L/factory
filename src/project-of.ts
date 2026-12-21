export function projectOf(itemId: string): string {
  if (typeof itemId !== 'string') return 'factory';
  const i = itemId.indexOf(':');
  if (i > 0) return itemId.slice(0, i);
  return 'factory';
}

export function localItemId(itemId: string): string {
  if (typeof itemId !== 'string') return itemId;
  const i = itemId.indexOf(':');
  if (i > 0) return itemId.slice(i + 1);
  return itemId;
}

export function filterByProject<T extends { item_id: string }>(rows: T[], project?: string): T[] {
  if (project === undefined) return rows.slice();
  return rows.filter((r) => typeof r.item_id === 'string' && projectOf(r.item_id) === project);
}
