// What an attestation says. Signed as canonical JSON; the verifier recomputes every hash.
export type Payload = {
  ci_burn: { version: number; payload: 1 };
  repo: string; // owner/repo
  head_sha: string;
  tree: string;
  base_sha: string; // the merge-base the hashes were computed against
  filters: Record<string, { hash: string; commands_hash: string; files: number }>;
  image: Record<string, string | null>;
  tools: Record<string, Record<string, string>>;
  started_at: string;
  finished_at: string;
};

/** Stable JSON: keys sorted at every level, so the same payload always signs the same bytes. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)]));
  return v;
}
