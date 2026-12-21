// Treats top-level `null` request fields like missing ones.

export function withoutNullFields(req: any): any {
  if (req === null || typeof req !== 'object' || Array.isArray(req)) return req;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(req)) {
    if (v !== null) out[k] = v;
  }
  return out;
}
