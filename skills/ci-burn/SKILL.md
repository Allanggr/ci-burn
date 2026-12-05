---
name: ci-burn
description: "CI cost audit and attested local runs for GitHub Actions. Use when someone asks why CI is expensive, how many Actions minutes a repository burns, which workflows or jobs or authors (humans or bots, coding agents) cost the most, how to cut the GitHub Actions bill, or how to make a local test run count as the pull request's check ('prove I ran the tests'). Triggers in English and Portuguese: CI cost, Actions minutes, GitHub Actions bill, agents burning CI, runs per PR, custo do CI, minutos do Actions, conta do GitHub Actions, agentes gastando CI."
metadata:
  version: "0.1.0"
  source: "https://github.com/Allanggr/ci-burn"
---

# ci-burn

The AI measures and proposes; the human decides and merges. Evidence before claims: every
number comes from `ci-burn`'s output, never from memory.

## Requirements

- `gh` signed in (`gh auth status`), with read access to the repository's Actions and pull requests.
- Node 22.18 or newer. Run with `npx ci-burn@latest …` (no install) or `npm i -g ci-burn`.

## Steps

1. **Measure.** `npx ci-burn report owner/repo --days 7 --format markdown`. Seven days is the
   default: one `jobs` API call per run, and GitHub allows 5,000 calls an hour. The tool prints
   the call estimate and asks before a fetch over 500 runs; answer for the user or pass `--yes`
   when they agreed. Finished runs are cached, so a second report is free.
2. **Read the report with the user.** Lead with the 30-day cost, the `ci.yml`-like gate's share,
   runs per pull request, minutes per push to the default branch (the cascade), the author table
   (humans vs bots) and the attestable minutes. Say what the numbers rest on: per-job rounding to
   the minute, list prices, labels the tool could not price.
3. **Findings.** `npx ci-burn findings owner/repo --days 7`. For each finding, open the recipe
   named in it (`recipes/<id>.md` in this skill's repository) and read the workflow file before
   proposing anything. A finding marked `review` needs a human to confirm the workflow deploys
   nothing.
4. **Propose, as pull requests.** One PR per finding, the before numbers in the body (the
   report's lines), the recipe's reasoning in one paragraph, and the check the user can run a
   week later. Never change a deploy workflow (anything with `id-token: write`, cloud
   credentials, `kubectl`, `terraform apply`) without naming exactly what the change touches.
5. **The control.** When `attestable minutes` is a large share, explain `ci-burn attest`: the
   author runs the repository's checks locally, signs the result (Sigstore keyless, GitHub login),
   and the PR's `changes` job verifies the signature in one minute and skips the heavy jobs; the
   default branch keeps the full run. Propose a `.ci-burn.yml` for the two heaviest filters
   first. This changes what "green" means on a PR, so it is a recorded decision (ADR) of the
   repository's owner, not a quiet PR.
6. **Measure again** after 7 days and append the after numbers to the PR or the issue.

## Do not

- Quote minutes or dollars you did not just read from the tool's output.
- Apply changes without approval, or merge.
- Recommend a hard "Stop usage" GitHub budget: it blocks GitHub-hosted runners, so deploys.
  Alert-only budgets (75/90/100%) are safe.
