// The paths filters: either inline in .ci-burn.yml (`filters: {name: [globs]}`) or read from a
// dorny/paths-filter step of a workflow (`filters_from: .github/workflows/ci.yml#changes`), so a
// repository that already gates its jobs by filter attests by the same names and globs.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { matchesAny } from "./glob.ts";
import { show } from "./git.ts";

export type Filters = Record<string, string[]>;

/** The `filters:` block of the dorny/paths-filter step in job `jobId` of a workflow file. */
export function filtersFromWorkflow(workflowText: string, jobId: string): Filters {
  const doc = parse(workflowText) as { jobs?: Record<string, { steps?: { uses?: string; with?: { filters?: string | Record<string, unknown> } }[] }> };
  const job = doc?.jobs?.[jobId];
  if (!job) throw new Error(`filters_from: no job ${jobId} in the workflow`);
  const step = (job.steps ?? []).find((s) => typeof s.uses === "string" && s.uses.startsWith("dorny/paths-filter"));
  if (!step?.with?.filters) throw new Error(`filters_from: job ${jobId} has no dorny/paths-filter step with filters`);
  const raw = typeof step.with.filters === "string" ? (parse(step.with.filters) as Record<string, unknown>) : step.with.filters;
  const out: Filters = {};
  for (const [name, v] of Object.entries(raw)) {
    if (Array.isArray(v)) out[name] = v.map(String);
    else if (typeof v === "string") out[name] = [v];
    // `&anchor` shared lists and `- changed|added:` typed entries are not supported: skipped, the
    // caller sees the filter is missing.
  }
  return out;
}

/**
 * The filters, from the manifest or from the workflow `filters_from` names. `rev` is the revision
 * the workflow is read at: the base branch's tip, the same place the manifest comes from, so the
 * author's branch (which may be behind it, or change the workflow) never decides its own filters.
 * Without `rev`, the working tree.
 */
export function loadFilters(repoRoot: string, spec: { filters?: Filters; filters_from?: string }, rev?: string): Filters {
  if (spec.filters) return spec.filters;
  if (!spec.filters_from) throw new Error(".ci-burn.yml needs `filters` or `filters_from`");
  const [file, job] = spec.filters_from.split("#");
  if (!job) throw new Error("filters_from must be <workflow file>#<job id>");
  const text = rev ? show(repoRoot, rev, file) : readFileSync(`${repoRoot}/${file}`, "utf8");
  if (text === null) throw new Error(`filters_from: ${file} is not at ${rev}`);
  return filtersFromWorkflow(text, job);
}

/** The filters that at least one changed file matches. */
export function matchedFilters(filters: Filters, changedFiles: string[]): string[] {
  return Object.entries(filters).filter(([, globs]) => changedFiles.some((f) => matchesAny(f, globs))).map(([name]) => name);
}

/** The changed files a filter matches. */
export function filesOf(filters: Filters, name: string, changedFiles: string[]): string[] {
  return changedFiles.filter((f) => matchesAny(f, filters[name] ?? []));
}
