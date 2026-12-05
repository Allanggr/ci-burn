// Three rules, each proven on a real monorepo. A finding carries its evidence, the monthly
// minutes and dollars it could save, a recipe id, and how sure the rule is.
import type { Report } from "./metrics.ts";
import type { RunRecord } from "./cache.ts";

export type Finding = {
  rule: "per-merge-heavy-workflow" | "closed-pr-cleanup-without-paths" | "dispatch-fan-out";
  workflow: string;
  evidence: string;
  monthlyMinutes: number;
  monthlyCost: number;
  confidence: "high" | "medium" | "review";
  recipe: string;
};

const REPORT_WORDS = /report|audit|census|debt|coverage|metrics|lint|scan|stats|inventory/i;
/** A workflow whose name says it ships something: never proposed for a schedule, whatever its cost. */
const DEPLOY_WORDS = /image|deploy|apply|publish|release|build|cache|push|promote|rollout|sync|mirror|migrat/i;
const CLEANUP_WORDS = /clean|close|delete|drop|teardown|purge|prune/i;

export function findings(report: Report, recs: RunRecord[]): Finding[] {
  const out: Finding[] = [];
  const costPerMinute = report.total.minutes ? report.total.cost / report.total.minutes : 0;
  const scale = report.scale;

  // 1. A workflow that runs on every push to the default branch and is heavy: a nightly schedule does the same job.
  //    A workflow that also runs on pull requests is the gate and its push run is the safety net: never proposed.
  for (const [wf, b] of Object.entries(report.byWorkflow)) {
    if (recs.some((r) => r.run.name === wf && (r.run.event === "pull_request" || r.run.event === "merge_group"))) continue;
    if (DEPLOY_WORDS.test(wf)) continue; // an image build or an apply runs per merge by design
    const pushRuns = recs.filter((r) => r.run.name === wf && r.run.event === "push" && r.run.head_branch === report.defaultBranch);
    if (pushRuns.length < 20 / scale) continue; // fewer than 20 a month: not worth it
    const minutes = pushRuns.reduce((s, r) => s + runMinutes(r), 0);
    const perRun = minutes / pushRuns.length;
    if (perRun < 3) continue;
    const monthlyRuns = pushRuns.length * scale;
    const saved = (minutes * scale) * (1 - Math.min(1, 30 / monthlyRuns));
    if (saved < 500) continue;
    const named = REPORT_WORDS.test(wf);
    out.push({
      rule: "per-merge-heavy-workflow",
      workflow: wf,
      evidence: `${pushRuns.length} runs on ${report.defaultBranch} pushes in ${Math.round(report.days)} days, ${perRun.toFixed(1)} billed min each (${Math.round(minutes * scale)} min/month)`,
      monthlyMinutes: saved,
      monthlyCost: saved * costPerMinute,
      confidence: named ? "medium" : "review",
      recipe: "per-merge-report-to-schedule",
    });
  }

  // 2. A workflow that runs once per pull request close/open and bills a minute each time; a paths filter keeps it to the PRs that need it.
  for (const [wf, b] of Object.entries(report.byWorkflow)) {
    if (!CLEANUP_WORDS.test(wf)) continue;
    const prRuns = recs.filter((r) => r.run.name === wf && r.run.event === "pull_request");
    if (prRuns.length < 20 / scale) continue;
    const minutes = prRuns.reduce((s, r) => s + runMinutes(r), 0);
    if (minutes / prRuns.length > 3) continue;
    const saved = minutes * scale * 0.9;
    out.push({
      rule: "closed-pr-cleanup-without-paths",
      workflow: wf,
      evidence: `${prRuns.length} pull_request runs in ${Math.round(report.days)} days, ${(minutes / prRuns.length).toFixed(1)} billed min each`,
      monthlyMinutes: saved,
      monthlyCost: saved * costPerMinute,
      confidence: "medium",
      recipe: "closed-pr-cleanup-paths",
    });
  }

  // 3. Dispatches of one workflow that start within 10 minutes of the previous one: a queued run would have done the same work.
  for (const [wf, n] of Object.entries(report.dispatchPerWorkflow)) {
    if (n < 20 / scale) continue;
    const runs = recs.filter((r) => r.run.name === wf && r.run.event === "workflow_dispatch").sort((a, b) => a.run.created_at.localeCompare(b.run.created_at));
    let dup = 0, dupMinutes = 0;
    for (let i = 1; i < runs.length; i++) {
      const gap = (new Date(runs[i].run.created_at).getTime() - new Date(runs[i - 1].run.created_at).getTime()) / 60_000;
      if (gap < 10) { dup++; dupMinutes += runMinutes(runs[i]); }
    }
    if (dup < 10 / scale) continue;
    const saved = dupMinutes * scale * 0.8;
    out.push({
      rule: "dispatch-fan-out",
      workflow: wf,
      evidence: `${runs.length} dispatches in ${Math.round(report.days)} days, ${dup} of them within 10 minutes of the previous one`,
      monthlyMinutes: saved,
      monthlyCost: saved * costPerMinute,
      confidence: "medium",
      recipe: "dispatch-dedupe",
    });
  }
  return out.sort((a, b) => b.monthlyMinutes - a.monthlyMinutes);
}

function runMinutes(r: RunRecord): number {
  let m = 0;
  for (const j of r.jobs) {
    if (j.conclusion === "skipped" || !j.started_at || !j.completed_at) continue;
    const s = (new Date(j.completed_at).getTime() - new Date(j.started_at).getTime()) / 1000;
    if (s > 0) m += Math.ceil(s / 60);
  }
  return m;
}
