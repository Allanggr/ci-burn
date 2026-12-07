// Text and markdown views of a report and its findings. JSON is the report itself.
import type { Report } from "./metrics.ts";
import type { Finding } from "./findings.ts";

const n0 = (x: number) => Math.round(x).toLocaleString("en-US");
const n1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);
const usd = (x: number) => `$${(Math.round(x * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rate = (x: number) => `$${x.toFixed(3)}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

type Row = (string | number)[];

function table(headers: string[], rows: Row[], md: boolean): string {
  const cells = [headers, ...rows.map((r) => r.map(String))];
  if (md) {
    const line = (r: string[]) => `| ${r.join(" | ")} |`;
    return [line(headers), `|${headers.map(() => "---").join("|")}|`, ...rows.map((r) => line(r.map(String)))].join("\n");
  }
  const widths = headers.map((_, i) => Math.max(...cells.map((r) => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  return [fmt(headers), ...rows.map((r) => fmt(r.map(String)))].join("\n");
}

export function renderReport(r: Report, format: "text" | "markdown", top = 15): string {
  const md = format === "markdown";
  const h = (s: string) => (md ? `\n## ${s}\n` : `\n${s.toUpperCase()}\n`);
  const s = r.scale;
  const out: string[] = [];
  out.push(md ? `# ci-burn: ${r.owner}/${r.repo}` : `ci-burn · ${r.owner}/${r.repo}`);
  out.push(`${Math.round(r.days)} days since ${r.since.slice(0, 10)} · ${n0(r.total.runs)} runs · ${n0(r.total.jobs)} billed jobs · default branch ${r.defaultBranch}`);
  if (r.truncatedDays.length) out.push(`WARNING: ${r.truncatedDays.length} (workflow, day) listings hit GitHub's 1,000-run cap; totals are a floor.`);
  if (r.unreadable.length) out.push(`WARNING: ${r.unreadable.length} run(s) left out, GitHub did not return their jobs (first: ${r.unreadable[0].name} ${r.unreadable[0].id}); totals are a floor.`);
  out.push(h("Total"));
  out.push(table(["", "this window", "per 30 days"], [
    ["billed minutes", n0(r.total.minutes), n0(r.total.minutes * s)],
    ["2-core-equivalent minutes", n0(r.total.eq), n0(r.total.eq * s)],
    ["cost at list price", usd(r.total.cost), usd(r.total.cost * s)],
    ["rounding tax (billed minus used)", `${n0(r.total.roundingTax)} min (${pct(r.total.minutes ? r.total.roundingTax / r.total.minutes : 0)})`, n0(r.total.roundingTax * s)],
    ["jobs under 1 minute", n0(r.total.underOneMinuteJobs), n0(r.total.underOneMinuteJobs * s)],
    ["re-run attempts", `${n0(r.total.rerunMinutes)} min`, n0(r.total.rerunMinutes * s)],
    ["cancelled jobs", `${n0(r.total.cancelledMinutes)} min`, n0(r.total.cancelledMinutes * s)],
    ["unpriced minutes (unknown or self-hosted labels)", n0(r.total.unpricedMinutes), n0(r.total.unpricedMinutes * s)],
  ], md));

  out.push(h("Agent-era numbers"));
  out.push(table(["", "value"], [
    ["pull requests opened / merged", `${n0(r.prs.count)} / ${n0(r.prs.merged)}`],
    ["CI runs per pull request", n1(r.prs.runsPerPr)],
    ["pushes (distinct heads) per pull request", n1(r.prs.pushesPerPr)],
    ["billed minutes per merged pull request (all CI)", n1(r.prs.minutesPerMergedPr)],
    ["pull-request runs' share of minutes", pct(r.total.minutes ? r.prs.prMinutes / r.total.minutes : 0)],
    [`pushes to ${r.defaultBranch} with runs`, n0(r.cascade.pushes)],
    ["runs per push to the default branch (cascade)", n1(r.cascade.runsPerPush)],
    ["billed minutes per push to the default branch", n1(r.cascade.minutesPerPush)],
    ["same tree tested again by the same workflow", `${n0(r.repeatedTrees.minutes)} min on ${n0(r.repeatedTrees.shas)} trees`],
    ["attestable minutes (PR-run jobs of a minute or more; upper bound)", `${n0(r.attestable.minutes)} min, ${usd(r.attestable.cost)} (${pct(r.attestable.share)} of all)`],
  ], md));

  out.push(h("By branch class"));
  out.push(table(["class", "runs", "billed min", "2-core eq", "cost", "share"], Object.entries(r.byBranchClass).map(([k, b]) => [k, n0(b.runs), n0(b.minutes), n0(b.eq), usd(b.cost), pct(r.total.cost ? b.cost / r.total.cost : 0)]), md));
  out.push(h("By event"));
  out.push(table(["event", "runs", "billed min", "cost", "share"], Object.entries(r.byEvent).sort((a, b) => b[1].cost - a[1].cost).map(([k, b]) => [k, n0(b.runs), n0(b.minutes), usd(b.cost), pct(r.total.cost ? b.cost / r.total.cost : 0)]), md));
  out.push(h("By runner"));
  out.push(table(["label", "rate/min", "billed min", "cost", "share"], Object.entries(r.byRunner).sort((a, b) => b[1].cost - a[1].cost).map(([k, b]) => [k, b.known ? rate(b.rate) : "unpriced", n0(b.minutes), usd(b.cost), pct(r.total.cost ? b.cost / r.total.cost : 0)]), md));
  out.push(h(`Top ${top} workflows`));
  out.push(table(["workflow", "runs", "min/run", "billed min", "cost", "share", "cost/30d"], Object.entries(r.byWorkflow).sort((a, b) => b[1].cost - a[1].cost).slice(0, top).map(([k, b]) => [k, n0(b.runs), n1(b.perRun), n0(b.minutes), usd(b.cost), pct(r.total.cost ? b.cost / r.total.cost : 0), usd(b.cost * s)]), md));
  out.push(h(`Top ${top} jobs`));
  out.push(table(["workflow › job", "runner", "jobs", "min/job", "billed min", "cost", "cost/30d"], r.topJobs.slice(0, top).map((j) => [`${j.workflow} › ${j.job}`, j.runner, n0(j.count), n1(j.avg), n0(j.minutes), usd(j.cost), usd(j.cost * s)]), md));
  out.push(h("Always-on jobs (in 95%+ of a workflow's runs)"));
  out.push(table(["workflow › job", "billed min", "cost/30d"], r.alwaysOn.slice(0, 10).map((a) => [`${a.workflow} › ${a.job}`, n0(a.minutes), usd(a.minutes * (r.total.minutes ? r.total.cost / r.total.minutes : 0) * s)]), md));
  out.push(h("By author (PR author for PR runs, actor otherwise)"));
  out.push(table(["author", "kind", "PRs", "billed min", "cost", "share"], r.byAuthor.slice(0, 12).map((a) => [a.author, a.bot ? "bot" : "human", n0(a.prs), n0(a.minutes), usd(a.cost), pct(r.total.cost ? a.cost / r.total.cost : 0)]), md));
  const disp = Object.entries(r.dispatchPerWorkflow).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (disp.length) { out.push(h("workflow_dispatch runs per workflow")); out.push(table(["workflow", "dispatches"], disp.map(([k, v]) => [k, n0(v)]), md)); }
  if (r.largerRunnerJobs.length) { out.push(h("Jobs on larger or macOS runners")); out.push(table(["workflow › job", "runner", "jobs", "min/job", "cost/30d"], r.largerRunnerJobs.slice(0, 8).map((j) => [`${j.workflow} › ${j.job}`, j.runner, n0(j.count), n1(j.avg), usd(j.cost * s)]), md)); }
  return out.join("\n") + "\n";
}

export function renderFindings(fs: Finding[], format: "text" | "markdown"): string {
  const md = format === "markdown";
  if (!fs.length) return "No finding: none of the three rules matched this window.\n";
  const out: string[] = [md ? "## Findings (ranked by minutes saved per 30 days)" : "FINDINGS (ranked by minutes saved per 30 days)"];
  fs.forEach((f, i) => {
    out.push(`\n${i + 1}. ${f.workflow} — ${f.rule} [${f.confidence}]`);
    out.push(`   saves ~${n0(f.monthlyMinutes)} min/month (${usd(f.monthlyCost)}); evidence: ${f.evidence}`);
    out.push(`   recipe: recipes/${f.recipe}.md`);
  });
  return out.join("\n") + "\n";
}
