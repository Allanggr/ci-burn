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

const HELP = `ci-burn — CI cost audit and attested local runs

  ci-burn report   <owner/repo> [--days 7] [--format text|markdown|json] [--rate label=usd ...] [--integration br1,br2] [--top 15] [--yes]
  ci-burn findings <owner/repo> [--days 7] [--format text|markdown|json]
  ci-burn fetch    <owner/repo> [--days 7] [--yes]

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
    },
  });
  const [command, target] = positionals;
  if (values.help || !command || !["report", "findings", "fetch"].includes(command)) { process.stdout.write(HELP); return command ? 2 : 0; }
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
