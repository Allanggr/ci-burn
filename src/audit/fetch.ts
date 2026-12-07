// Fetch the window: workflows, then each workflow's runs per day (cached once a day is over),
// then each run's jobs (cached forever once the run is complete). Prints the call estimate first.
import { GitHub, daysBetween, pool, type Pull } from "./github.ts";
import { RunCache, type Run, type RunRecord } from "./cache.ts";

export type Window = { since: Date; days: string[] };

export type Dataset = {
  owner: string;
  repo: string;
  defaultBranch: string;
  since: string;
  records: RunRecord[];
  pulls: Pull[];
  truncatedDays: { workflow: string; day: string }[];
  /** Runs whose jobs GitHub would not return after the retries; they are left out of every number. */
  unreadable: { id: number; name: string; error: string }[];
  calls: number;
};

export function windowOf(days: number, now = new Date()): Window {
  const since = new Date(now.getTime() - days * 86_400_000);
  return { since, days: daysBetween(since, now) };
}

export async function fetchDataset(
  gh: GitHub,
  owner: string,
  repo: string,
  window: Window,
  opts: { cache?: RunCache; concurrency?: number; log?: (s: string) => void; confirm?: (estimate: string) => Promise<boolean> } = {},
): Promise<Dataset> {
  const log = opts.log ?? (() => {});
  const cache = opts.cache ?? new RunCache(owner, repo);
  const today = new Date().toISOString().slice(0, 10);
  const meta = await gh.repo(owner, repo);
  const workflows = (await gh.workflows(owner, repo)).filter((w) => w.state === "active" || w.state === "disabled_manually");
  log(`${workflows.length} workflows, ${window.days.length} days (${window.days[0]} to ${window.days[window.days.length - 1]})`);

  // Listings: one call per (workflow, day) not yet cached, more for busy days.
  const listings: { workflow: (typeof workflows)[number]; day: string }[] = [];
  const runs = new Map<number, Run>();
  const truncatedDays: Dataset["truncatedDays"] = [];
  for (const w of workflows) for (const day of window.days) listings.push({ workflow: w, day });
  const missing: typeof listings = [];
  for (const l of listings) {
    const ids = l.day < today ? cache.getDay(l.workflow.id, l.day) : null;
    if (ids) for (const id of ids) {
      const rec = cache.getRun(id);
      if (rec) runs.set(id, rec.run);
      else missing.push(l); // the day's listing is known but a run of it is not cached: list again
    } else missing.push(l);
  }
  const uniqueMissing = [...new Map(missing.map((l) => [`${l.workflow.id}-${l.day}`, l])).values()];
  log(`listing ${uniqueMissing.length} (workflow, day) pairs (${listings.length - uniqueMissing.length} cached)`);
  const listed = await pool(uniqueMissing, opts.concurrency ?? 8, async (l) => {
    const { runs: rs, truncated } = await gh.runsOfDay(owner, repo, l.workflow.id, l.day);
    if (truncated) truncatedDays.push({ workflow: l.workflow.name, day: l.day });
    return { ...l, runs: rs };
  });
  for (const l of listed) {
    for (const r of l.runs) runs.set(r.id, r);
    if (l.day < today && l.runs.every((r) => r.status === "completed")) cache.putDay(l.workflow.id, l.day, l.runs.map((r) => r.id));
  }

  // Jobs: one call per run (more over 100 jobs), skipping cached complete runs.
  const need = [...runs.values()].filter((r) => !cache.getRun(r.id));
  const limit = await gh.rateLimit();
  const over = Math.max(0, need.length - limit.remaining);
  const estimate = `${need.length} runs to fetch jobs for (${runs.size - need.length} cached); about ${need.length} API calls; ` +
    `${limit.remaining} calls left this hour` + (over > 0 ? `, so about ${Math.ceil(over / 5000)} hour-long wait(s) (first reset in ${limit.resetInMinutes} min)` : "");
  log(estimate);
  if (opts.confirm && need.length > 500 && !(await opts.confirm(estimate))) throw new Error("aborted");
  let done = 0;
  const inMemory = new Map<number, RunRecord>(); // runs still in progress: never cached
  const unreadable: Dataset["unreadable"] = [];
  await pool(need, opts.concurrency ?? 8, async (r) => {
    try {
      const jobs = await gh.jobs(owner, repo, r.id);
      const rec: RunRecord = { run: r, jobs };
      if (r.status === "completed") cache.putRun(rec);
      else inMemory.set(r.id, rec);
    } catch (e) {
      // One run GitHub will not serve must not cost the report: it is counted and named, not fetched.
      const error = e instanceof Error ? e.message : String(e);
      if (/rate limit|aborted/i.test(error)) throw e;
      unreadable.push({ id: r.id, name: r.name, error: error.slice(0, 160) });
      log(`run ${r.id} (${r.name}) left out: ${error.slice(0, 120)}`);
    }
    done++;
    if (done % 200 === 0) log(`  ${done}/${need.length} runs`);
  });
  const records: RunRecord[] = [];
  for (const r of runs.values()) {
    const rec = cache.getRun(r.id) ?? inMemory.get(r.id) ?? null;
    if (rec && new Date(rec.run.created_at) >= window.since) records.push(rec);
  }
  log(`fetching pull requests since ${window.since.toISOString().slice(0, 10)}`);
  const pulls = await gh.pullsSince(owner, repo, window.since.toISOString());
  if (unreadable.length) log(`${unreadable.length} run(s) left out: GitHub did not return their jobs`);
  return { owner, repo, defaultBranch: meta.default_branch, since: window.since.toISOString(), records, pulls, truncatedDays, unreadable, calls: gh.calls };
}
