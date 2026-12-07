// The numbers. Everything is computed from the dataset; nothing calls the network.
import { billedMinutes, jobSeconds, priceRunner, twoCoreEquivalent, type Runner } from "./billing.ts";
import type { Dataset } from "./fetch.ts";
import type { Pull } from "./github.ts";
import type { RunRecord } from "./cache.ts";

export type Bucket = { minutes: number; eq: number; cost: number; runs: number; jobs: number; raw: number };
const bucket = (): Bucket => ({ minutes: 0, eq: 0, cost: 0, runs: 0, jobs: 0, raw: 0 });

export type JobLine = { workflow: string; job: string; runner: string; minutes: number; eq: number; cost: number; count: number; avg: number };

export type Report = {
  owner: string;
  repo: string;
  since: string;
  days: number;
  defaultBranch: string;
  total: Bucket & { roundingTax: number; rerunMinutes: number; cancelledMinutes: number; underOneMinuteJobs: number; unpricedMinutes: number };
  byWorkflow: Record<string, Bucket & { perRun: number }>;
  byEvent: Record<string, Bucket>;
  byBranchClass: Record<"default" | "integration" | "pr" | "other", Bucket>;
  byRunner: Record<string, Bucket & { rate: number; known: boolean }>;
  topJobs: JobLine[];
  prs: { count: number; merged: number; runsPerPr: number; pushesPerPr: number; minutesPerMergedPr: number; prMinutes: number };
  byAuthor: { author: string; bot: boolean; prs: number; minutes: number; cost: number }[];
  cascade: { pushes: number; runsPerPush: number; minutesPerPush: number; perWorkflow: Record<string, number> };
  dispatchPerWorkflow: Record<string, number>;
  alwaysOn: { workflow: string; job: string; minutes: number; share: number }[];
  repeatedTrees: { minutes: number; shas: number };
  largerRunnerJobs: JobLine[];
  attestable: { minutes: number; cost: number; share: number };
  truncatedDays: Dataset["truncatedDays"];
  unreadable: Dataset["unreadable"];
  scale: number; // factor to 30 days
};

export function isBot(login: string | undefined | null): boolean {
  if (!login) return false;
  return /\[bot\]$/.test(login) || /^(dependabot|github-actions|renovate)$/.test(login);
}

export function buildReport(ds: Dataset, opts: { rates?: Record<string, number>; integrationBranches?: string[]; days?: number } = {}): Report {
  const since = new Date(ds.since);
  const days = opts.days ?? Math.max(1, (Date.now() - since.getTime()) / 86_400_000);
  const scale = 30 / days;
  const rates = opts.rates ?? {};
  const integration = new Set(opts.integrationBranches ?? guessIntegrationBranches(ds));

  const total = { ...bucket(), roundingTax: 0, rerunMinutes: 0, cancelledMinutes: 0, underOneMinuteJobs: 0, unpricedMinutes: 0 };
  const byWorkflow: Record<string, Bucket & { perRun: number }> = {};
  const byEvent: Record<string, Bucket> = {};
  const byBranchClass: Report["byBranchClass"] = { default: bucket(), integration: bucket(), pr: bucket(), other: bucket() };
  const byRunner: Record<string, Bucket & { rate: number; known: boolean }> = {};
  const jobAgg = new Map<string, JobLine & { runnerObj: Runner }>();
  const runsPerWorkflow = new Map<string, number>();
  const jobPresence = new Map<string, Map<string, { runs: number; minutes: number }>>();

  // PR join: run.pull_requests[] first, then head branch of a PR updated in the window.
  const prByBranch = new Map<string, Pull>();
  const prByNumber = new Map<number, Pull>();
  for (const p of ds.pulls) {
    prByNumber.set(p.number, p);
    if (!prByBranch.has(p.head.ref)) prByBranch.set(p.head.ref, p);
  }
  const prRuns = new Map<number, { runs: number; shas: Set<string>; minutes: number; cost: number }>();
  const authorAgg = new Map<string, { bot: boolean; prs: Set<number>; minutes: number; cost: number }>();
  const pushCascade = new Map<string, { runs: number; minutes: number; workflows: Set<string> }>();
  const cascadePerWorkflow: Record<string, number> = {};
  const dispatchPerWorkflow: Record<string, number> = {};
  const treeSeen = new Map<string, Set<string>>(); // workflow+sha -> set of event:branch
  const treeMinutes = new Map<string, number>();
  let prHeavyMinutes = 0, prHeavyCost = 0; // PR-run minutes in jobs that ran a minute or more: what a local attested run could stand for

  for (const rec of ds.records) {
    const { run, jobs } = rec;
    const wf = run.name;
    const isPr = run.event === "pull_request" || run.event === "pull_request_target";
    let runMinutes = 0, runEq = 0, runCost = 0, runRaw = 0;
    for (const job of jobs) {
      const minutes = billedMinutes(job);
      if (minutes === 0) continue;
      const raw = jobSeconds(job) / 60;
      const runner = priceRunner(job.labels ?? [], rates);
      const eq = twoCoreEquivalent(minutes, runner);
      const cost = minutes * runner.rate;
      runMinutes += minutes; runEq += eq; runCost += cost; runRaw += raw;
      if (isPr && raw >= 1) { prHeavyMinutes += minutes; prHeavyCost += cost; }
      total.jobs++;
      total.roundingTax += minutes - raw;
      if (raw < 1) total.underOneMinuteJobs++;
      if (!runner.known) total.unpricedMinutes += minutes;
      if ((job.run_attempt ?? run.run_attempt) > 1) total.rerunMinutes += minutes;
      if (job.conclusion === "cancelled") total.cancelledMinutes += minutes;
      const rb = (byRunner[runner.label] ??= { ...bucket(), rate: runner.rate, known: runner.known });
      rb.minutes += minutes; rb.eq += eq; rb.cost += cost; rb.jobs++;
      const jobName = job.name.split(" / ")[0].replace(/ \(\d+\/\d+\)$/, "");
      const key = `${wf}\u0000${jobName}`;
      const jl = jobAgg.get(key) ?? { workflow: wf, job: jobName, runner: runner.label, minutes: 0, eq: 0, cost: 0, count: 0, avg: 0, runnerObj: runner };
      jl.minutes += minutes; jl.eq += eq; jl.cost += cost; jl.count++;
      jobAgg.set(key, jl);
      const pres = jobPresence.get(wf) ?? new Map();
      const pj = pres.get(jobName) ?? { runs: 0, minutes: 0 };
      pj.runs++; pj.minutes += minutes;
      pres.set(jobName, pj);
      jobPresence.set(wf, pres);
    }
    const add = (b: Bucket) => { b.minutes += runMinutes; b.eq += runEq; b.cost += runCost; b.raw += runRaw; b.runs++; b.jobs += jobs.length; };
    add(total);
    add((byWorkflow[wf] ??= { ...bucket(), perRun: 0 }));
    add((byEvent[run.event] ??= bucket()));
    runsPerWorkflow.set(wf, (runsPerWorkflow.get(wf) ?? 0) + 1);
    const cls = run.event === "pull_request" || run.event === "pull_request_target" ? "pr"
      : run.head_branch === ds.defaultBranch ? "default"
      : run.head_branch && integration.has(run.head_branch) ? "integration" : "other";
    add(byBranchClass[cls]);

    // PRs and authors
    let pr: Pull | undefined;
    if (run.event === "pull_request" || run.event === "pull_request_target") {
      const n = run.pull_requests?.[0]?.number;
      pr = (n !== undefined ? prByNumber.get(n) : undefined) ?? (run.head_branch ? prByBranch.get(run.head_branch) : undefined);
      const id = pr?.number ?? -(hash(run.head_branch ?? String(run.id)));
      const e = prRuns.get(id) ?? { runs: 0, shas: new Set(), minutes: 0, cost: 0 };
      e.runs++; e.shas.add(run.head_sha); e.minutes += runMinutes; e.cost += runCost;
      prRuns.set(id, e);
    }
    const author = pr?.user?.login ?? run.actor?.login ?? "unknown";
    const a = authorAgg.get(author) ?? { bot: isBot(author) || pr?.user?.type === "Bot" || run.actor?.type === "Bot", prs: new Set<number>(), minutes: 0, cost: 0 };
    if (pr) a.prs.add(pr.number);
    a.minutes += runMinutes; a.cost += runCost;
    authorAgg.set(author, a);

    // Cascade: everything that runs on a default-branch sha after a push
    if (run.head_branch === ds.defaultBranch && run.event !== "schedule" && run.event !== "pull_request") {
      const c = pushCascade.get(run.head_sha) ?? { runs: 0, minutes: 0, workflows: new Set() };
      c.runs++; c.minutes += runMinutes; c.workflows.add(wf);
      pushCascade.set(run.head_sha, c);
      cascadePerWorkflow[wf] = (cascadePerWorkflow[wf] ?? 0) + runMinutes;
    }
    if (run.event === "workflow_dispatch") dispatchPerWorkflow[wf] = (dispatchPerWorkflow[wf] ?? 0) + 1;

    // Same tree tested more than once by the same workflow
    const tk = `${wf}\u0000${run.head_sha}`;
    const seen = treeSeen.get(tk) ?? new Set();
    const sig = `${run.event}:${run.head_branch}`;
    if (seen.size > 0 && !seen.has(sig)) treeMinutes.set(tk, (treeMinutes.get(tk) ?? 0) + runMinutes);
    seen.add(sig);
    treeSeen.set(tk, seen);
  }
  for (const [wf, b] of Object.entries(byWorkflow)) b.perRun = b.runs ? b.minutes / b.runs : 0;

  const topJobs = [...jobAgg.values()].map((j) => ({ ...j, avg: j.count ? j.minutes / j.count : 0 })).sort((a, b) => b.cost - a.cost || b.eq - a.eq);
  const largerRunnerJobs = topJobs.filter((j) => j.runnerObj.cores > 2 || j.runnerObj.family === "macos").map(strip);

  // Always-on: present in >= 95% of a workflow's runs, workflows with >= 10 runs
  const alwaysOn: Report["alwaysOn"] = [];
  for (const [wf, pres] of jobPresence) {
    const n = runsPerWorkflow.get(wf) ?? 0;
    if (n < 10) continue;
    for (const [job, p] of pres) if (p.runs >= 0.95 * n) alwaysOn.push({ workflow: wf, job, minutes: p.minutes, share: p.runs / n });
  }
  alwaysOn.sort((a, b) => b.minutes - a.minutes);

  const prsInWindow = ds.pulls.filter((p) => new Date(p.created_at) >= since);
  const merged = prsInWindow.filter((p) => p.merged_at).length;
  const prEntries = [...prRuns.values()];
  const prMinutes = prEntries.reduce((s, e) => s + e.minutes, 0);
  const prs = {
    count: prsInWindow.length,
    merged,
    runsPerPr: prEntries.length ? prEntries.reduce((s, e) => s + e.runs, 0) / prEntries.length : 0,
    pushesPerPr: prEntries.length ? prEntries.reduce((s, e) => s + e.shas.size, 0) / prEntries.length : 0,
    minutesPerMergedPr: merged ? total.minutes / merged : 0,
    prMinutes,
  };
  const byAuthor = [...authorAgg.entries()].map(([author, a]) => ({ author, bot: a.bot, prs: a.prs.size, minutes: a.minutes, cost: a.cost })).sort((a, b) => b.minutes - a.minutes);
  const cascades = [...pushCascade.values()];
  const cascade = {
    pushes: cascades.length,
    runsPerPush: cascades.length ? cascades.reduce((s, c) => s + c.runs, 0) / cascades.length : 0,
    minutesPerPush: cascades.length ? cascades.reduce((s, c) => s + c.minutes, 0) / cascades.length : 0,
    perWorkflow: cascadePerWorkflow,
  };
  const repeatedTrees = { minutes: [...treeMinutes.values()].reduce((s, m) => s + m, 0), shas: treeMinutes.size };
  // Attestable (upper bound): PR-run minutes in jobs that ran a minute or more (the one-minute orchestration jobs stay in CI)
  const attestable = { minutes: prHeavyMinutes, cost: prHeavyCost, share: total.minutes ? prHeavyMinutes / total.minutes : 0 };

  return {
    owner: ds.owner, repo: ds.repo, since: ds.since, days, defaultBranch: ds.defaultBranch, total, byWorkflow, byEvent, byBranchClass, byRunner,
    topJobs: topJobs.map(strip), prs, byAuthor, cascade, dispatchPerWorkflow, alwaysOn, repeatedTrees, largerRunnerJobs, attestable, truncatedDays: ds.truncatedDays, unreadable: ds.unreadable ?? [], scale,
  };
}

function strip(j: JobLine & { runnerObj?: Runner }): JobLine {
  const { runnerObj: _r, ...rest } = j;
  return rest;
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) + 1;
}

/** Branches other than the default that receive pushes in the window from more than one author count as integration branches. */
export function guessIntegrationBranches(ds: Dataset): string[] {
  const authors = new Map<string, Set<string>>();
  for (const { run } of ds.records) {
    if (run.event !== "push" || !run.head_branch || run.head_branch === ds.defaultBranch) continue;
    const s = authors.get(run.head_branch) ?? new Set();
    s.add(run.actor?.login ?? "?");
    authors.set(run.head_branch, s);
  }
  return [...authors.entries()].filter(([, s]) => s.size > 1).map(([b]) => b);
}

export function records(ds: Dataset): RunRecord[] { return ds.records; }
