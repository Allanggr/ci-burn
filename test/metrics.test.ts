import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, isBot } from "../src/audit/metrics.ts";
import { findings } from "../src/audit/findings.ts";
import { renderFindings, renderReport } from "../src/audit/render.ts";
import { fixture } from "./fixtures.ts";

test("bots are told from humans by login", () => {
  assert.equal(isBot("robo[bot]"), true);
  assert.equal(isBot("dependabot"), true);
  assert.equal(isBot("alice"), false);
});

test("the report adds up and the agent-era numbers follow the fixture", () => {
  const r = buildReport(fixture(), { days: 7 });
  // ci PR runs: 2 x (1 + 3 + 10) + (1 + 3 + 4) + (1 + 3) = 40 billed minutes, plus 25 cleanup runs of 1 minute
  assert.equal(r.byBranchClass.pr.minutes, 65);
  // 8-core minutes cost 0.022: 20 min -> $0.44; plus 45 standard PR minutes -> $0.27
  assert.ok(Math.abs(r.byBranchClass.pr.cost - (20 * 0.022 + 45 * 0.006)) < 1e-9);
  assert.equal(r.prs.count, 3);
  assert.equal(r.prs.merged, 2);
  // 4 runs on the 3 known PRs plus 25 cleanup runs whose PRs are outside the window, each counted as its own PR
  assert.ok(Math.abs(r.prs.runsPerPr - 29 / 28) < 1e-9);
  assert.equal(r.cascade.pushes, 30);
  assert.equal(r.cascade.runsPerPush, 4);
  assert.equal(r.cascade.minutesPerPush, 8 + 8 + 1 + 6);
  assert.equal(r.byWorkflow["Debt report"].runs, 30);
  assert.equal(r.byWorkflow["Debt report"].perRun, 8);
  const sum = Object.values(r.byWorkflow).reduce((s, b) => s + b.minutes, 0);
  assert.equal(sum, r.total.minutes);
  assert.equal(r.total.underOneMinuteJobs, 30 + 30 + 25 + 4); // changes x34, prune x30, drop x25
  assert.equal(r.dispatchPerWorkflow["staging-apply"], 24);
  const bot = r.byAuthor.find((a) => a.author === "robo[bot]");
  assert.equal(bot?.bot, true);
  assert.equal(bot?.prs, 1);
  assert.ok(r.alwaysOn.some((a) => a.workflow === "ci" && a.job === "guards"));
  assert.ok(r.attestable.minutes > 0 && r.attestable.minutes < r.byBranchClass.pr.minutes);
  const text = renderReport(r, "text");
  assert.match(text, /Debt report/);
  assert.match(renderReport(r, "markdown"), /^\| /m);
});

test("the three rules fire on the fixture, the per-merge report first", () => {
  const ds = fixture();
  const r = buildReport(ds, { days: 7 });
  const fs = findings(r, ds.records);
  assert.deepEqual(fs.map((f) => f.rule), ["per-merge-heavy-workflow", "dispatch-fan-out", "closed-pr-cleanup-without-paths"]);
  assert.ok(!fs.some((f) => f.workflow === "web-prod-images"), "an image build per merge is by design, not a finding");
  const debt = fs[0];
  assert.equal(debt.workflow, "Debt report");
  // 30 runs in 7 days -> ~129 runs/month of 8 min = 1029 min; nightly keeps 30 of them: saves 1 - 30/129
  assert.ok(debt.monthlyMinutes > 700 && debt.monthlyMinutes < 850, String(debt.monthlyMinutes));
  assert.match(renderFindings(fs, "text"), /per-merge-report-to-schedule/);
});
