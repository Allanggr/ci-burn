# Dispatch fan-out → one apply per burst

**What the rule saw.** Several workflows end with `gh workflow run deploy.yml --ref staging`
(or an `actions/github-script` dispatch), so one push that rebuilds five images dispatches the
same apply five times within a couple of minutes. With `cancel-in-progress: false` (right for a
deploy) they queue and each one applies the same manifests again.

**The change, two parts.**

1. The dispatched workflow checks out the ref's tip, not the commit of the dispatch:

   ```yaml
   steps:
     - uses: actions/checkout@v4
       with:
         ref: ${{ github.ref_name }}   # newest commit of the branch at run time
   ```

   A run that waited in the queue then applies the newest pin, so one run stands for the
   burst (newest wins, which is what the queue already does for in-flight runs).

2. Each dispatcher skips the dispatch when a run of that workflow on that ref is already queued:

   ```bash
   if [ -z "$(gh run list --workflow deploy.yml --branch staging --status queued --json databaseId --jq '.[0].databaseId')" ]; then
     gh workflow run deploy.yml --ref staging
   else
     echo "deploy.yml already queued on staging; it will apply this pin too"
   fi
   ```

   A run already *in progress* does not count: it checked out before this pin landed, so a new
   dispatch is still needed. `ci-burn` ships this as the composite action `actions/dispatch-dedupe`.

**What it does not break.** Every pin still gets applied, by the queued run instead of its own.
A dispatcher that needs the apply to finish before its next step (rare) must keep its own run.
If a guard in your repo checks that deploy jobs run only on pushes, the guard is unchanged: the
dispatch is still made from the push job.

**How to measure after.** `workflow_dispatch runs per workflow` in the report should fall to
about one per burst.

**Confidence.** `medium`: the rule counts dispatches within 10 minutes of the previous one; read
the dispatched workflow before switching its checkout to the ref tip.
