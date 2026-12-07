// A small synthetic repository: 3 PRs by two humans and a bot, pushes to main with a cascade,
// a per-merge report, a closed-PR cleanup, and dispatch fan-out.
import type { Dataset } from "../src/audit/fetch.ts";
import type { Job, Run, RunRecord } from "../src/audit/cache.ts";
import type { Pull } from "../src/audit/github.ts";

let id = 1000;
const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

function job(name: string, minutes: number, start: number, labels = ["ubuntu-24.04"], conclusion = "success"): Job {
  return { id: id++, name, status: "completed", conclusion, started_at: iso(start), completed_at: iso(start + minutes * 60_000), labels, run_attempt: 1 };
}

function run(name: string, event: string, branch: string, sha: string, at: number, jobs: Job[], extra: Partial<Run> = {}): RunRecord {
  const r: Run = {
    id: id++, name, workflow_id: name.length, event, status: "completed", conclusion: "success", head_branch: branch, head_sha: sha,
    run_attempt: 1, run_number: id, created_at: iso(at), updated_at: iso(at + 600_000), actor: { login: "alice" }, pull_requests: [], ...extra,
  };
  return { run: r, jobs };
}

export function fixture(): Dataset {
  const records: RunRecord[] = [];
  const pulls: Pull[] = [
    { number: 1, user: { login: "alice" }, created_at: iso(t0), updated_at: iso(t0 + 3600_000), merged_at: iso(t0 + 3600_000), head: { ref: "feat/a", sha: "a2" }, base: { ref: "main" } },
    { number: 2, user: { login: "bob" }, created_at: iso(t0), updated_at: iso(t0 + 3600_000), merged_at: null, head: { ref: "fix/b", sha: "b1" }, base: { ref: "main" } },
    { number: 3, user: { login: "robo[bot]", type: "Bot" }, created_at: iso(t0), updated_at: iso(t0 + 3600_000), merged_at: iso(t0 + 7200_000), head: { ref: "bot/c", sha: "c1" }, base: { ref: "main" } },
  ];
  // PR 1: two pushes, two ci runs (changes 0.5 min, guards 2.5, unit 10 on 8-core)
  for (const [i, sha] of ["a1", "a2"].entries()) {
    const at = t0 + i * 600_000;
    records.push(run("ci", "pull_request", "feat/a", sha, at, [job("changes", 0.5, at), job("guards", 2.5, at), job("unit", 10, at, ["ubuntu-24-8core"])], { pull_requests: [{ number: 1 }] }));
  }
  records.push(run("ci", "pull_request", "fix/b", "b1", t0, [job("changes", 0.5, t0), job("guards", 2.5, t0), job("unit", 4, t0)], { pull_requests: [{ number: 2 }], actor: { login: "bob" } }));
  records.push(run("ci", "pull_request", "bot/c", "c1", t0, [job("changes", 0.5, t0), job("guards", 2.5, t0)], { pull_requests: [{ number: 3 }], actor: { login: "robo[bot]", type: "Bot" } }));
  // 30 merges to main: ci push + Debt report (3 jobs, 8 min) + cache-prune workflow_run (0.3 min) each
  for (let i = 0; i < 30; i++) {
    const at = t0 + i * 3600_000;
    const sha = `m${i}`;
    records.push(run("ci", "push", "main", sha, at, [job("changes", 0.5, at), job("guards", 2.5, at), job("unit", 4, at)]));
    records.push(run("Debt report", "push", "main", sha, at, [job("measure", 3, at), job("dead-code", 4, at), job("report", 1, at)]));
    records.push(run("cache-prune", "workflow_run", "main", sha, at + 300_000, [job("prune", 0.3, at + 300_000)]));
  }
  // 30 prod image builds on main, 6 min each: per merge by design, never a schedule finding
  for (let i = 0; i < 30; i++) { const at = t0 + i * 3600_000; records.push(run("web-prod-images", "push", "main", `m${i}`, at, [job("build", 6, at)])); }
  // 25 closed-PR cleanups of 0.5 min
  for (let i = 0; i < 25; i++) records.push(run("pr-cleanup", "pull_request", `x/${i}`, `x${i}`, t0 + i * 60_000, [job("drop", 0.5, t0)], { pull_requests: [] }));
  // dispatch fan-out: 24 dispatches of staging-apply, in bursts of 4 within 2 minutes
  for (let i = 0; i < 24; i++) {
    const at = t0 + Math.floor(i / 4) * 3600_000 + (i % 4) * 30_000;
    records.push(run("staging-apply", "workflow_dispatch", "staging", `s${Math.floor(i / 4)}`, at, [job("apply", 2.5, at)]));
  }
  return { owner: "acme", repo: "widgets", defaultBranch: "main", since: iso(t0 - 86_400_000), records, pulls, truncatedDays: [], unreadable: [], calls: 0 };
}
