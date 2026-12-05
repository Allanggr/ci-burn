# ci-burn

**Prove you ran it.** A CI cost audit for GitHub Actions, built for teams whose coding agents open
fifty pull requests a day, and a control that lets a local run count as the pull request's check.

Status: v0.1, the audit. The attested local run (`ci-burn attest` / `ci-burn verify`) is in progress.

## Why

GitHub bills every job rounded up to the minute, and an agent pushes often. Measured on one
private monorepo (156 workflows, 6 engineers plus agents): 1,561 pull requests in 30 days,
about 15,000 workflow runs and 165,000 2-core-equivalent minutes a month, with the merge gate
at 54% of the bill and a per-merge debt report at 14%. The repository already had every
standard optimisation. What was left was structural: the same tree tested on the PR, on the
integration branch and on main; a cascade of runs after each merge; ten workflows dispatching
the same apply.

Measuring minutes is a solved problem (see [docs/market.md](docs/market.md)). ci-burn adds the
agent-era numbers nobody reports, three findings proven on real data, and the control.

## Audit

```bash
npx ci-burn report owner/repo --days 7            # text; --format markdown|json
npx ci-burn findings owner/repo --days 7          # ranked, with recipes
```

Token: `GITHUB_TOKEN`/`GH_TOKEN`, or your `gh auth login`. Read-only. Finished runs are cached
(macOS `~/Library/Caches/ci-burn`, Linux `$XDG_CACHE_HOME/ci-burn`), so a second report is free.
One `jobs` API call per run: the tool prints the estimate and asks before a fetch over 500 runs.

The report gives the usual numbers (billed minutes and cost per workflow, job, runner, event
and branch class; rounding tax; re-runs; cancelled) and these:

- runs per pull request and pushes per pull request
- billed minutes per merged pull request
- minutes per author, humans vs bots (PR author for PR runs, actor otherwise)
- runs and minutes per push to the default branch (the cascade a merge starts)
- `workflow_dispatch` runs per workflow (fan-out)
- always-on jobs (present in 95%+ of a workflow's runs) and their minutes
- the same tree tested again by the same workflow
- **attestable minutes**: PR-run minutes in jobs of a minute or more, what a local attested run could stand for

### Findings (v0.1)

| Rule | Recipe |
|---|---|
| A heavy workflow on every push to the default branch that is not the gate | [per-merge report → schedule](recipes/per-merge-report-to-schedule.md) |
| A one-minute cleanup on every closed pull request | [paths filter on `closed`](recipes/closed-pr-cleanup-paths.md) |
| Several workflows dispatching the same apply within minutes | [dispatch dedupe](recipes/dispatch-dedupe.md) |

Prices are GitHub's list prices read from the runner pricing page on 2026-12-05 (`--rate label=usd`
overrides, and prices unknown labels). Numbers are per-job round-ups from the jobs API, the same
way GitHub counts; they are not your invoice.

## The control (in progress)

`ci-burn attest` runs the checks your `.ci-burn.yml` maps to each paths filter, signs the result
with Sigstore (keyless, your GitHub login), publishes it as a git ref and a commit status.
`ci-burn verify`, one minute in the PR's `changes` job, checks the signature, the identity
allowlist, the exact patch hash and the commands, and turns those filters off; their jobs read as
skipped and the gate passes them. The default branch always runs everything. Trust equals the
author's, made explicit: the same trust a repository with zero required approvals already grants.

## Claude Code skill

```bash
npx skills add Allanggr/ci-burn        # or: gh skill install Allanggr/ci-burn ci-burn
```

The skill runs the audit, reads the recipes and proposes pull requests with the before numbers.
It never applies a change by itself.

## Development

```bash
npm ci && npm run typecheck && npm test
node --experimental-strip-types src/cli.ts report owner/repo
```

MIT.
