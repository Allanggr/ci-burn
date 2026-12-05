// End to end with the real Sigstore: in GitHub Actions (id-token: write), builds a fixture
// repository whose manifest trusts this workflow's identity, attests with cosign (ambient OIDC),
// then verifies with the sigstore library, and tries the tamper cases. Run by ci.yml.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attest } from "../src/attest/attest.ts";
import { verifyAttestation } from "../src/verify/verify.ts";
import { publishRef } from "../src/attest/publish.ts";

const sh = (cwd: string, cmd: string) => execFileSync("sh", ["-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@x" } }).trim();
const must = (cond: unknown, msg: string) => { if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); } console.log(`ok: ${msg}`); };

const workflowRef = process.env.GITHUB_WORKFLOW_REF; // owner/repo/.github/workflows/ci.yml@refs/...
if (!workflowRef || !process.env.ACTIONS_ID_TOKEN_REQUEST_URL) { console.log("not in GitHub Actions with an OIDC token: skipped"); process.exit(0); }
const identity = `https://github.com/${workflowRef}`;
const issuer = "https://token.actions.githubusercontent.com";

const dir = mkdtempSync(join(tmpdir(), "ci-burn-e2e-"));
const origin = join(dir, "origin.git");
const work = join(dir, "work");
sh(dir, "git init -q --bare origin.git && git init -q -b main work");
mkdirSync(join(work, "apps/web"), { recursive: true });
const manifest = (ids: string) => `version: 1
trust:
  mode: sigstore
  issuer: ${issuer}
  identities: [${ids}]
  max_age_days: 1
filters:
  web: ['apps/web/**']
checks:
  web:
    tools: [node]
    run:
      - { cwd: apps/web, cmd: "test -f ok.txt" }
`;
writeFileSync(join(work, ".ci-burn.yml"), manifest(`"${identity}"`));
writeFileSync(join(work, "apps/web/a.txt"), "one\n");
sh(work, `git add -A && git commit -q -m base && git remote add origin ${origin} && git push -q -u origin main`);
sh(work, "git checkout -q -b feat && echo two >> apps/web/a.txt && touch apps/web/ok.txt && git add -A && git commit -q -m change");

const r = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "fixture/e2e" });
must(r.attested.length === 1 && r.refCommit, "attest signed with Sigstore and published the ref");

const ok = await verifyAttestation({ repoRoot: work, base: "origin/main" });
if (ok.identity !== identity) {
  const refc0 = sh(work, `git rev-parse refs/ci-burn/attest/${sh(work, "git rev-parse HEAD")}`);
  const b = JSON.parse(sh(work, `git show ${refc0}:payload.sigstore.json`));
  console.log("bundle mediaType:", b.mediaType, "keys:", Object.keys(b), "verificationMaterial keys:", Object.keys(b.verificationMaterial ?? {}), "tlog:", JSON.stringify(b.verificationMaterial?.tlogEntries?.map((e: Record<string, unknown>) => ({ ...e, canonicalizedBody: "…", inclusionProof: e.inclusionProof ? "yes" : "no" }))));
  console.log("rejected:", ok.rejected.join(" | "));
}
must(ok.identity === identity, `verify accepted the workflow identity ${identity}`);
must(Object.keys(ok.attested).join() === "web", "verify accepted the web filter");

// the base lists another identity: the same bundle is refused
writeFileSync(join(work, ".ci-burn.yml"), manifest('"https://github.com/someone-else/repo/.github/workflows/x.yml@refs/heads/main"'));
sh(work, "git stash -q && git checkout -q main && git stash pop -q && git commit -qam identity && git push -q origin main && git checkout -q feat && git merge -q --no-edit main");
const r2 = await attest({ repoRoot: work, base: "origin/main", githubToken: null, repoSlug: "fixture/e2e" });
must(r2.refCommit, "attested again after the merge");
const refused = await verifyAttestation({ repoRoot: work, base: "origin/main" });
must(Object.keys(refused.attested).length === 0 && /no listed identity/.test(refused.rejected.join()), "an identity the base does not list is refused");

// a payload edited after signing: the signature no longer matches
sh(work, "git checkout -q main && git reset -q --hard HEAD~1 && git push -q --force origin main && git checkout -q feat");
const head = sh(work, "git rev-parse HEAD");
const refc = sh(work, `git rev-parse refs/ci-burn/attest/${head}`);
const bundle = sh(work, `git show ${refc}:payload.sigstore.json`);
const payload = JSON.parse(sh(work, `git show ${refc}:payload.json`));
payload.filters.web.hash = "0".repeat(64);
publishRef(work, head, { "payload.json": JSON.stringify(payload), "payload.sigstore.json": bundle });
const tampered = await verifyAttestation({ repoRoot: work, base: "origin/main" });
must(Object.keys(tampered.attested).length === 0, "a payload edited after signing is refused");
console.log("e2e: all good");
