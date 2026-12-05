# Per-merge report → nightly schedule

**What the rule saw.** A workflow runs on every push to the default branch, takes several billed
minutes, and never runs on pull requests, so it is not the merge gate. Reports, audits, debt or
coverage trackers, dependency inventories and censuses look like this. With agents merging 30
to 50 PRs a day, such a workflow runs 30 to 50 times a day and the result of run 31 is the same
as run 30 to anyone who reads it once a morning.

**The change.** Replace the push trigger with a schedule, keep the manual trigger:

```yaml
on:
  schedule:
    - cron: '0 6 * * *'   # once a night, UTC; pick your quiet hour
  workflow_dispatch:
```

If the workflow compares itself with "the previous run" (a trend), a nightly run keeps that.
If a step reads `github.sha` to tag an artifact, it still gets the default branch's tip.

**What it does not break.** The workflow deploys nothing and gates nothing, or the rule would
not have proposed it: a workflow that also runs on `pull_request` is skipped by design. Check
the workflow for `id-token: write`, cloud credentials or `kubectl`/`terraform apply` before
you change it; if you find them, it is a deploy and this recipe is wrong for it.

**How to measure after.** A week later: `ci-burn report owner/repo --days 7`. The workflow's
`runs` column should read about 7, and its share should be gone from the top table.

**Confidence.** `medium` when the workflow's name says report/audit/census/debt/coverage/lint/scan;
`review` otherwise: read it first.
