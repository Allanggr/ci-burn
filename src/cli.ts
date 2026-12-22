#!/usr/bin/env node
// ci-burn: CI cost audit and attested local runs.
//   ci-burn report  owner/repo [--days 7] [--format text|markdown|json] [--rate label=usd]... [--yes]
//   ci-burn findings owner/repo [--days 7] [--format text|markdown|json]
//   ci-burn fetch   owner/repo [--days 7]          (fill the cache only)
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { GitHub, githubToken } from "./audit/github.ts";
import { fetchDataset, windowOf } from "./audit/fetch.ts";
import { buildReport } from "./audit/metrics.ts";
import { findings } from "./audit/findings.ts";
import { renderFindings, renderReport } from "./audit/render.ts";
import { attest } from "./attest/attest.ts";
import { verifyAttestation } from "./verify/verify.ts";
import { appendFileSync } from "node:fs";

const HELP = `ci-burn — CI cost audit and attested local runs

  ci-burn report   <owner/repo> [--days 7] [--format text|markdown|json] [--rate label=usd ...] [--integration br1,br2] [--top 15] [--yes]
  ci-burn findings <owner/repo> [--days 7] [--format text|markdown|json]
  ci-burn fetch    <owner/repo> [--days 7] [--yes]

  ci-burn attest   [--base origin/main] [--only filter,filter] [--no-status] [--dry-run] [--check-only | --sign-only]
  ci-burn verify   [--base origin/main] [--head <sha>] [--status-creator <login>] [--format json|github-output]

attest: runs the checks of .ci-burn.yml for the filters this branch touches, signs the result
(Sigstore, through cosign) and publishes it as refs/ci-burn/attest/<head sha> plus a commit status.
--check-only runs and keeps the result; --sign-only signs what was kept (a login that expired, or a
machine without a browser: run the checks, then sign when you are at the screen).
verify: in the pull request's CI; prints the filters whose attestation holds, as JSON, or writes
\`attested=<json>\` to $GITHUB_OUTPUT with --format github-output. Never fails the job: no
attestation means an empty object and the jobs run.

Token: GITHUB_TOKEN or GH_TOKEN, else \`gh auth token\`. Needs actions:read and pull_requests:read on the repository.
Cache: finished runs are cached under ~/Library/Caches/ci-burn (macOS) or $XDG_CACHE_HOME/ci-burn; a second report over the same days is free.
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      days: { type: "string", default: "7" },
      format: { type: "string", default: "text" },
      rate: { type: "string", multiple: true, default: [] },
      integration: { type: "string" },
      top: { type: "string", default: "15" },
      yes: { type: "boolean", default: false },
      quiet: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      base: { type: "string", default: "origin/main" },
      head: { type: "string" },
      only: { type: "string" },
      "no-status": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "check-only": { type: "boolean", default: false },
      "sign-only": { type: "boolean", default: false },
      "status-creator": { type: "string" },
    },
  });
  const [command, target] = positionals;
  if (values.help || !command || !["report", "findings", "fetch", "attest", "verify"].includes(command)) { process.stdout.write(HELP); return command ? 2 : 0; }
  const quietLog = values.quiet ? () => {} : (s: string) => process.stderr.write(`ci-burn: ${s}\n`);
  if (command === "attest") {
    let token: string | null = null;
    if (!values["no-status"]) { try { token = githubToken(); } catch { quietLog("no GitHub token: the commit status is skipped"); } }
    const r = await attest({ repoRoot: process.cwd(), base: values.base, only: values.only?.split(",").filter(Boolean), githubToken: token, dryRun: values["dry-run"], checkOnly: values["check-only"], signOnly: values["sign-only"], identityToken: process.env.SIGSTORE_ID_TOKEN, log: quietLog });
    process.stdout.write(`${values["check-only"] ? "checks passed, kept for --sign-only" : "attested"}: ${r.attested.join(", ") || "nothing"}\n`);
    if (r.skippedNoCheck.length) process.stdout.write(`no check in .ci-burn.yml, CI runs them: ${r.skippedNoCheck.join(", ")}\n`);
    if (r.stillInCi.length) process.stdout.write(`left to CI: ${r.stillInCi.join(", ")}\n`);
    return 0;
  }
  if (command === "verify") {
    const r = await verifyAttestation({ repoRoot: process.cwd(), base: values.base, head: values.head, statusCreator: values["status-creator"] ?? null, log: quietLog });
    const json = JSON.stringify(r.attested);
    if (values.format === "github-output" && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `attested=${json}\n`);
    else process.stdout.write(json + "\n");
    return 0;
  }
  if (!target || !/^[^/]+\/[^/]+$/.test(target)) { process.stderr.write("usage: ci-burn <command> owner/repo\n"); return 2; }
  const [owner, repo] = target.split("/");
  const days = Number(values.days);
  if (!Number.isFinite(days) || days <= 0 || days > 90) { process.stderr.write("--days must be between 1 and 90\n"); return 2; }
  const format = values.format as "text" | "markdown" | "json";
  const rates: Record<string, number> = {};
  for (const r of values.rate ?? []) { const [l, v] = r.split("="); if (l && v && Number.isFinite(Number(v))) rates[l] = Number(v); }
  const log = values.quiet ? () => {} : (s: string) => process.stderr.write(`ci-burn: ${s}\n`);

  const gh = new GitHub(githubToken(), fetch, log);
  const confirm = async (estimate: string) => {
    if (values.yes || !process.stdin.isTTY) return true;
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const a = await rl.question(`${estimate}. Continue? [y/N] `);
    rl.close();
    return /^y/i.test(a);
  };
  const ds = await fetchDataset(gh, owner, repo, windowOf(days), { log, confirm });
  log(`${ds.records.length} runs in the window, ${ds.calls} API calls`);
  if (command === "fetch") return 0;
  const report = buildReport(ds, { rates, integrationBranches: values.integration?.split(",").filter(Boolean), days });
  if (command === "report") {
    process.stdout.write(format === "json" ? JSON.stringify(report, null, 2) + "\n" : renderReport(report, format, Number(values.top)));
    return 0;
  }
  const fs = findings(report, ds.records);
  process.stdout.write(format === "json" ? JSON.stringify(fs, null, 2) + "\n" : renderFindings(fs, format));
  return 0;
}

main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { process.stderr.write(`ci-burn: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
