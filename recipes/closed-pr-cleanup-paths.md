# Closed-PR cleanup → only for the pull requests that need it

**What the rule saw.** A small workflow runs once per pull request (typically on `closed`) and
bills a minute each time, because a job of ten seconds is billed as one. Cleaning up a PR's
preview tables, buckets or environments is the common case. Most PRs never created what it
cleans up.

**The change.** Add the same paths filter the creating job uses:

```yaml
on:
  pull_request:
    types: [closed]
    paths:
      - 'apps/data/**'          # the paths whose PR job created the resources
      - '.github/workflows/this-cleanup.yml'
```

GitHub evaluates `paths` on `pull_request` events against the PR's changed files, so a closed
PR that never touched those paths produces no run at all (not a skipped run: no run, no minute).

**What it does not break.** Keep the backstop the resource already has (a TTL, an expiry, a
nightly sweep). A PR that touched the paths still gets its cleanup.

**How to measure after.** The workflow's `runs` in `ci-burn report` should drop to about the
share of PRs touching those paths.

**Confidence.** `medium`: the rule matches by name (clean, close, delete, drop, teardown, purge,
prune) and by shape (one short run per PR). Confirm the workflow is a cleanup before changing it.
