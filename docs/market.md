# Market notes (2026-12-05)

What exists, read from READMEs and landing pages on this date. Prices and features change; check before quoting.

## Measuring minutes (open source)

| Tool | Shape | What it measures | Note |
|---|---|---|---|
| [runbill](https://github.com/Blackman99/runbill) | Python CLI + Action | billed minutes per workflow/job from the runs API, re-run share, `--by branch,event` | 1 star |
| [gha-cost](https://github.com/ravsau/gha-cost) | agent skill + `measure.py` | billed minutes per workflow, fixes in order (fewer runs, fewer jobs, cheaper runners), opens PRs | 4 stars, 2026-11-30, built because agents multiplied the author's minutes |
| [gh-ci-meter](https://github.com/Prymera-Consulting-Private-Limited/gh-ci-meter) | gh extension (Go) | cost, queue wait vs run, busiest hours, runner pool sizing, cancelled-before-start | per-day listing to beat the 1,000-run cap, local cache |
| [gh-octoscope](https://github.com/noamtamir/gh-octoscope), gh-actuse, gh-actions-usage | gh extensions | usage reports | |
| [cicd-optimizer](https://github.com/mrckurz/cicd-optimizer) | Python CLI | static rules on workflow YAML (+ run history), auto-fix YAML, HTML dashboard | GitHub and GitLab |
| Sengi `actions-audit.sh` | gh + jq script | billed vs used, rounding tax, re-runs, cancelled | by a runner vendor |

## SaaS

| Product | Price | Features | Gap |
|---|---|---|---|
| TrimCI | Free (2 repos), $7 and $16 per contributor | failure cost, retry tax, queue time, percentiles, AI fix suggestions, PDF report | no budgets, no per-PR, no author attribution |
| Pipetrics | Free, $10 per repo, enterprise | cost profiler to the step, filters, Slack, Grafana, MCP server for coding agents | budgets and suggestions announced for 2026; no attribution |
| Latchkey | n/a | dollar caps per agent batch | not CI-specific |

## Runners (per minute, 2 vCPU Linux x64, list prices seen in blogs; verify on each vendor)

GitHub $0.006 (8-core $0.022) · Blacksmith and WarpBuild ~$0.004 (8-core ~$0.016) · Namespace $0.002 to $0.004 · Depot $0.006 (per-second) · Ubicloud $0.00125 · Sengi $0.001 to $0.003 · RunsOn: your AWS bill plus a licence.

## The gap ci-burn takes

None of the above measures runs per pull request, minutes per author or bot, the cascade a
merge starts, or dispatch fan-out, and none lets a local run stand for the pull request's
check. Remote test caches (Turborepo, Nx) make CI jobs fast but every job still bills a minute
and still needs the CI run.
