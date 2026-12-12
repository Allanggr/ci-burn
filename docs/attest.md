# Attested local runs

A pull request's CI exists for four reasons: a clean identical machine, a public receipt per
commit, the merged tree tested, and the default branch's run before a deploy. Agents push often,
so every push re-runs the suite on a rented machine that the author's machine already ran. The
attested local run keeps the receipt and the default branch's run, and lets the author's machine
stand for the pull request's heavy jobs.

## How it works

1. **`.ci-burn.yml`** at the repository root names the paths filters (inline, or read from the
   `dorny/paths-filter` step of a workflow), the checks each filter needs, and whom to trust.
2. **`ci-burn attest`** (author's machine, human or agent): finds the filters the branch touches
   since its merge-base, hashes each filter's patch (status plus zero-context diff per file, so a
   merge of the base changes nothing), runs the checks of the filters that have one, on the host
   or inside the `image:` named, stops at the first failure, and signs the payload with Sigstore
   through `cosign` (a browser login, or the link it prints; CI gets the ambient token). It pushes
   `payload.json` and `payload.sigstore.json` to `refs/ci-burn/attest/<head sha>` and posts the
   commit status `ci-burn/attest`.
3. **`ci-burn verify`** (the pull request's first job, read-only token): reads `.ci-burn.yml`
   **at the base branch's tip** (the pull request cannot add an identity or weaken a check, and a
   revocation on the base reaches every open PR at its next run), fetches the
   ref, verifies the bundle against the issuer and the identity list, checks the head, the age,
   each filter's commands hash and patch hash, and outputs `{filter: hash}` for what holds. Any
   doubt is "not attested": the jobs run as before.
4. The repository's own gating step turns those filters off; their jobs read as skipped, and the
   merge gate treats a skip as it treats a paths-filter skip. The default branch never skips.

### Two steps when the login cannot happen right away

The Sigstore device-flow code is valid for 5 minutes, and a check run can take longer than that.
`ci-burn attest --check-only` runs the checks and keeps the passing payload in the worktree's git
dir (`.git/ci-burn/pending-<head>.json`, never in the tree); `ci-burn attest --sign-only`, when you
are at the screen, signs and publishes it in seconds. A kept payload is refused once the head, the
tree or a filter's patch hash changed, and deleted once published. A plain `attest` whose signing
fails says the same: the checks are kept, run `--sign-only`.

## What it does not do

- It does not stop a dishonest author or a compromised laptop: the identity list is the trust,
  the same trust a repository with zero required approvals already grants. Keep the full run on
  the default branch and revert a red one.
- It does not make environments equal by itself. Pin tools, or give the check an `image:`.
- It does not replace the one-minute jobs that decide and gate: those stay in CI.

## Trust modes

- `sigstore` (default): keyless, the certificate carries the signer's identity. With the
  interactive GitHub login the identity is the account's **email**, issuer
  `https://github.com/login/oauth`. In GitHub Actions it is the workflow URI, issuer
  `https://token.actions.githubusercontent.com`. Both go in `identities`.
- `github-token`: no signature; the `ci-burn/attest` commit status's creator must be listed.
  Anyone with push access can post a status. For pilots, not for a product.

## Example

```yaml
version: 1
trust:
  mode: sigstore
  issuer: https://github.com/login/oauth
  identities: [alice@example.com, bob@example.com]
  max_age_days: 7
filters_from: .github/workflows/ci.yml#changes
checks:
  page_studio:
    tools: [node, docker]
    run:
      - { cmd: "docker compose up -d postgres" }
      - { cwd: apps/ts/page-studio/web, cmd: "npm ci && npm run lint && npm run typecheck && npm test && npm run build" }
      - { cwd: apps/ts/page-studio/worker, cmd: "npm ci && npm run lint && npm test" }
  worker:
    image: node:22-alpine
    run:
      - { cwd: apps/worker, cmd: "npm ci && npm test" }
```

In the pull request workflow, before the step that decides which jobs run:

```yaml
- uses: Allanggr/ci-burn/actions/verify@<commit>   # built from source at that commit in the job, no npm install scripts
  id: attested
# steps.attested.outputs.attested is {"page_studio":"<hash>"} when the attestation holds
```
