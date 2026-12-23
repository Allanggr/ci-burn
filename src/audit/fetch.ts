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

  // Listings: the repository's runs per day (one call per 100 runs), cached once the day is over
  // and every run of it complete. A day over GitHub's 1,000-run cap is listed workflow by workflow.
  const runs = new Map<number, Run>();
  const truncatedDays: Dataset["truncatedDays"] = [];
  const missing: string[] = [];
  for (const day of window.days) {
    const ids = day < today ? cache.getDay(0, day) : null;
    if (ids && ids.every((id) => cache.getRun(id))) for (const id of ids) runs.set(id, cache.getRun(id)!.run);
    else missing.push(day);
  }
  log(`listing ${missing.length} day(s) (${window.days.length - missing.length} cached)`);
  const listed = await pool(missing, Math.min(4, opts.concurrency ?? 8), async (day) => {
    const { runs: rs, truncated } = await gh.runsOfDay(owner, repo, day);
    if (!truncated) return { day, runs: rs };
    // Over the cap: per workflow, each under it or named as truncated.
    const all: Run[] = [];
    for (const w of workflows) {
      const r = await gh.runsOfDay(owner, repo, day, w.id);
      if (r.truncated) truncatedDays.push({ workflow: w.name, day });
      all.push(...r.runs);
    }
    return { day, runs: all };
  });
  for (const l of listed) {
    for (const r of l.runs) runs.set(r.id, r);
    if (l.day < today && l.runs.every((r) => r.status === "completed")) cache.putDay(0, l.day, l.runs.map((r) => r.id));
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
