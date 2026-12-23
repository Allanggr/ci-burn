import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filtersFromWorkflow, matchedFilters } from "../src/attest/filters.ts";
import { commandsHash, parseManifest } from "../src/attest/manifest.ts";
import { changedFiles, mergeBase, patchHash } from "../src/attest/git.ts";
import { attest } from "../src/attest/attest.ts";
import { verifyAttestation } from "../src/verify/verify.ts";
import { fetchRef, publishRef } from "../src/attest/publish.ts";

const sh = (cwd: string, cmd: string) => execFileSync("sh", ["-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@x" } }).trim();

const WORKFLOW = `name: ci
on: [pull_request]
jobs:
  changes:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: dorny/paths-filter@v3
        id: filter
        with:
          filters: |
            web: ['apps/web/**', 'packages/ui/**', '.github/workflows/ci.yml']
            # a comment
            docs:
              - 'docs/**'
`;

const MANIFEST = `version: 1
trust:
  mode: github-token
  identities: [alice]
  max_age_days: 7
filters_from: .github/workflows/ci.yml#changes
checks:
  web:
    run:
      - { cwd: apps/web, cmd: "sh check.sh" }
`;

/** A repository with a bare origin, a main with the manifest and workflow, and a feature branch. */
function repo(): { work: string; origin: string } {
  const dir = mkdtempSync(join(tmpdir(), "ci-burn-test-"));
  const origin = join(dir, "origin.git");
  const work = join(dir, "work");
  sh(dir, `git init -q --bare origin.git && git init -q -b main work`);
  mkdirSync(join(work, ".github/workflows"), { recursive: true });
  mkdirSync(join(work, "apps/web"), { recursive: true });
  mkdirSync(join(work, "docs"), { recursive: true });
  writeFileSync(join(work, ".github/workflows/ci.yml"), WORKFLOW);
  writeFileSync(join(work, ".ci-burn.yml"), MANIFEST);
  writeFileSync(join(work, "apps/web/check.sh"), "test -f ok.txt\n");
  writeFileSync(join(work, "apps/web/a.txt"), "one\n");
  writeFileSync(join(work, "docs/readme.md"), "docs\n");
  sh(work, `git add -A && git commit -q -m base && git remote add origin ${origin} && git push -q -u origin main`);
  sh(work, `git checkout -q -b feat && echo two >> apps/web/a.txt && touch apps/web/ok.txt && git add -A && git commit -q -m change`);
  return { work, origin };
}

test("filters come out of a dorny/paths-filter step, flow and block lists, comments ignored", () => {
  const f = filtersFromWorkflow(WORKFLOW, "changes");
  assert.deepEqual(f.web, ["apps/web/**", "packages/ui/**", ".github/workflows/ci.yml"]);
  assert.deepEqual(f.docs, ["docs/**"]);
  assert.deepEqual(matchedFilters(f, ["apps/web/a.txt"]), ["web"]);
  assert.deepEqual(matchedFilters(f, ["README.md"]), []);
  assert.throws(() => filtersFromWorkflow(WORKFLOW, "nope"), /no job nope/);
});

test("the manifest is validated and a check's commands hash changes with any edit", () => {
  const m = parseManifest(MANIFEST);
  assert.equal(m.trust.mode, "github-token");
  const h = commandsHash(m.checks.web);
  assert.notEqual(h, commandsHash({ run: [{ cwd: "apps/web", cmd: "true" }] }));
  assert.notEqual(h, commandsHash({ image: "node:24", run: m.checks.web.run }), "the image is part of the commands");
  assert.throws(() => parseManifest("version: 2\n"), /version must be 1/);
  assert.throws(() => parseManifest("version: 1\ntrust: {mode: sigstore, identities: [a@b]}\nchecks: {}\n"), /issuer/);
});

test("the patch hash follows the branch's own change and survives a merge of the base", () => {
  const { work } = repo();
  const base = mergeBase(work, "origin/main");
  const files = changedFiles(work, base, "HEAD");
  assert.deepEqual(files.map((f) => `${f.status} ${f.path}`), ["M apps/web/a.txt", "A apps/web/ok.txt"]);
  const h1 = patchHash(work, base, "HEAD", files);
  // main moves in an unrelated file; the branch merges it: same patch, same hash
  sh(work, `git checkout -q main && echo more >> docs/readme.md && git commit -qam docs && git push -q origin main && git checkout -q feat && git merge -q --no-edit main`);
  const base2 = mergeBase(work, "origin/main");
  assert.notEqual(base, base2);
  const files2 = changedFiles(work, base2, "HEAD");
  assert.equal(patchHash(work, base2, "HEAD", files2), h1);
  // the branch changes the file again: another hash
  sh(work, `echo three >> apps/web/a.txt && git commit -qam more`);
  assert.notEqual(patchHash(work, base2, "HEAD", changedFiles(work, base2, "HEAD")), h1);
  assert.notEqual(patchHash(work, base2, "HEAD", files2, "label=yes"), h1, "a salt is part of the hash");
});

test("attest publishes a ref the verifier accepts; every tamper case is rejected", async () => {
  const { work } = repo();
  const log = () => {};
  const r = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", log });
  assert.deepEqual(r.attested, ["web"]);
  assert.ok(r.refCommit);
  const head = sh(work, "git rev-parse HEAD");
  assert.ok(fetchRef(work, head));

  // accepted: the status creator is listed
  const ok = await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log });
  assert.deepEqual(Object.keys(ok.attested), ["web"]);
  assert.equal(ok.identity, "alice");

  // unlisted identity
  const bob = await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "bob", log });
  assert.deepEqual(bob.attested, {});
  // no status at all
  assert.deepEqual((await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: null, log })).attested, {});
  // stale
  assert.deepEqual((await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", now: new Date(Date.now() + 8 * 86_400_000), log })).attested, {});

  // the PR weakens the check in its own tree: attest reads the manifest at the base's tip, so it runs the real
  // check anyway and the attestation holds; a payload forged with the weaker commands is rejected by verify
  writeFileSync(join(work, ".ci-burn.yml"), MANIFEST.replace('"sh check.sh"', '"true"'));
  sh(work, "git commit -qam weaken");
  const weak = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", log });
  assert.deepEqual(weak.attested, ["web"]);
  assert.deepEqual(Object.keys((await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log })).attested), ["web"]);
  {
    const h = sh(work, "git rev-parse HEAD");
    const refc = sh(work, `git rev-parse refs/ci-burn/attest/${h}`);
    const forged = JSON.parse(sh(work, `git show ${refc}:payload.json`));
    forged.filters.web.commands_hash = "f".repeat(64);
    publishRef(work, h, { "payload.json": JSON.stringify(forged) });
    const rej = await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log });
    assert.deepEqual(rej.attested, {});
    assert.match(rej.rejected.join("\n"), /commands differ from the base/);
  }
  sh(work, "git reset -q --hard HEAD~1");

  // the base revokes the identity after the attestation: refused at the next run, no rebase needed
  sh(work, `git checkout -q main && sed -i.bak 's/identities: \\[alice\\]/identities: [carol]/' .ci-burn.yml && rm -f .ci-burn.yml.bak && git commit -qam revoke && git push -q origin main && git checkout -q feat`);
  const revoked = await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log });
  assert.deepEqual(revoked.attested, {});
  assert.match(revoked.rejected[0], /not a listed identity/);
  sh(work, `git checkout -q main && git reset -q --hard HEAD~1 && git push -q --force origin main && git checkout -q feat`);
  assert.deepEqual(Object.keys((await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log })).attested), ["web"], "restored");

  // a new commit without a new attestation: no ref for that head
  sh(work, "echo four >> apps/web/a.txt && git commit -qam four");
  const none = await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log });
  assert.deepEqual(none.attested, {});
  assert.match(none.rejected[0], /no refs\/ci-burn\/attest/);

  // a failing check publishes nothing
  sh(work, "rm apps/web/ok.txt && git commit -qam break");
  await assert.rejects(attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", log }), /web failed/);
  assert.equal(fetchRef(work, sh(work, "git rev-parse HEAD")), null);
});

test("a filter the branch touches but the manifest does not cover stays in CI", async () => {
  const { work } = repo();
  sh(work, "echo x >> docs/readme.md && git commit -qam docs");
  const r = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", dryRun: true, log: () => {} });
  assert.deepEqual(r.attested, ["web"]);
  assert.deepEqual(r.skippedNoCheck, ["docs"]);
});

test("the manifest and the filters come from the base branch's tip, not from the author's branch", async () => {
  const { work } = repo();
  const log = () => {};
  // the branch deletes the manifest and rewrites the workflow's filters: attest still uses main's
  sh(work, "git rm -q .ci-burn.yml && git commit -qm 'drop manifest'");
  writeFileSync(join(work, ".github/workflows/ci.yml"), WORKFLOW.replace("web: ['apps/web/**', 'packages/ui/**', '.github/workflows/ci.yml']", "web: ['nothing/**']"));
  sh(work, "git commit -qam 'rewrite filters'");
  const r = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", dryRun: true, log });
  assert.deepEqual(r.attested, ["web"], "main's filters match the branch's apps/web change");
  // a base without a manifest says so
  sh(work, "git checkout -q main && git rm -q .ci-burn.yml && git commit -qm 'no manifest on main' && git push -q origin main && git checkout -q feat");
  await assert.rejects(attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", dryRun: true, log }), /not on origin\/main/);
});

test("--check-only keeps the passing checks; --sign-only publishes them without running again; a new commit invalidates them", async () => {
  const { work } = repo();
  const log = () => {};
  const kept = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", checkOnly: true, log });
  assert.deepEqual(kept.attested, ["web"]);
  assert.equal(kept.refCommit, null);
  assert.equal(fetchRef(work, sh(work, "git rev-parse HEAD")), null, "nothing published yet");
  // the check would fail now (ok.txt gone from the tree, uncommitted): sign-only does not run it
  sh(work, "rm apps/web/ok.txt");
  const signed = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", signOnly: true, log });
  assert.deepEqual(signed.attested, ["web"]);
  assert.ok(signed.refCommit);
  assert.deepEqual(Object.keys((await verifyAttestation({ repoRoot: work, base: "origin/main", statusCreator: "alice", log })).attested), ["web"]);
  // kept payload is gone once published
  await assert.rejects(attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", signOnly: true, log }), /no checks kept/);
  // kept checks older than max_age_days are refused before any login
  sh(work, "git checkout -q apps/web/ok.txt && echo stale >> apps/web/a.txt && git commit -qam stale");
  await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", checkOnly: true, log });
  {
    const h = sh(work, "git rev-parse HEAD");
    const f = join(sh(work, "git rev-parse --absolute-git-dir"), "ci-burn", `pending-${h}.json`);
    const kept = JSON.parse(readFileSync(f, "utf8"));
    kept.finished_at = new Date(Date.now() - 8 * 86_400_000).toISOString();
    writeFileSync(f, JSON.stringify(kept));
  }
  await assert.rejects(attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", signOnly: true, log }), /days old/);
  // a new commit: the kept checks are for another commit
  sh(work, "echo five >> apps/web/a.txt && git commit -qam five");
  await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", checkOnly: true, log });
  sh(work, "echo six >> apps/web/a.txt && git commit -qam six");
  await assert.rejects(attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "acme/widgets", signOnly: true, log }), /no checks kept|another commit/);
});
