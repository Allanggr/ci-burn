// `ci-burn attest`: run the checks of the filters this branch touches, sign what ran, publish it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, git, githubRepo, headSha, mergeBase, patchHash, remoteUrl, treeOf, type Changed } from "./git.ts";
import { commandsHash, readManifest, type Manifest } from "./manifest.ts";
import { filesOf, loadFilters, matchedFilters } from "./filters.ts";
import { runCheck } from "./runner.ts";
import { canonical, type Payload } from "./payload.ts";
import { signBlob } from "./sign.ts";
import { postStatus, publishRef, REF_PREFIX } from "./publish.ts";

export type AttestOptions = {
  repoRoot: string;
  base: string; // the PR's base ref, e.g. origin/main
  remote?: string;
  only?: string[]; // attest these filters only
  identityToken?: string;
  githubToken?: string | null; // for the commit status; null skips it
  repoSlug?: string; // owner/repo override (tests)
  dryRun?: boolean; // run and build the payload, publish nothing
  /** Run the checks and keep the payload for a later --sign-only; sign and publish nothing. */
  checkOnly?: boolean;
  /** Skip the checks: sign and publish the payload a previous run kept for this head. */
  signOnly?: boolean;
  log?: (s: string) => void;
};

/** Where a passing payload waits for its signature: the worktree's git dir, never the tree. */
function pendingFile(repoRoot: string, head: string): string {
  const dir = join(git(repoRoot, ["rev-parse", "--absolute-git-dir"]), "ci-burn");
  mkdirSync(dir, { recursive: true });
  return join(dir, `pending-${head}.json`);
}

export type AttestResult = { payload: Payload; attested: string[]; skippedNoCheck: string[]; stillInCi: string[]; refCommit: string | null };

/** The filters the branch touches, with their hashes: the common half of attest and verify. */
export function filterHashes(repoRoot: string, manifest: Manifest, base: string, head: string, filtersRev?: string): { matched: string[]; files: Record<string, Changed[]>; hashes: Record<string, string> } {
  const filters = loadFilters(repoRoot, manifest, filtersRev);
  const changed = changedFiles(repoRoot, base, head);
  const paths = changed.map((c) => c.path);
  const matched = matchedFilters(filters, paths);
  const files: Record<string, Changed[]> = {};
  const hashes: Record<string, string> = {};
  for (const f of matched) {
    const own = new Set(filesOf(filters, f, paths));
    files[f] = changed.filter((c) => own.has(c.path));
    hashes[f] = patchHash(repoRoot, base, head, files[f]);
  }
  return { matched, files, hashes };
}

export async function attest(opts: AttestOptions): Promise<AttestResult> {
  const log = opts.log ?? ((s: string) => process.stderr.write(`ci-burn: ${s}\n`));
  const root = opts.repoRoot;
  // The manifest and the filters come from the base branch's tip: what `verify` reads. The branch
  // may be behind it or change the workflow; neither decides what is attested.
  const manifest = readManifest(root, opts.base);
  const head = headSha(root);
  const base = mergeBase(root, opts.base, head);
  const slug = opts.repoSlug ?? (() => { const g = githubRepo(remoteUrl(root, opts.remote)); return g ? `${g.owner}/${g.repo}` : "local/local"; })();
  const { matched, files, hashes } = filterHashes(root, manifest, base, head, opts.base);
  if (!matched.length) { log("no filter matches this branch's changes: nothing to attest"); }
  const toRun = matched.filter((f) => manifest.checks[f] && (!opts.only || opts.only.includes(f)));
  const skippedNoCheck = matched.filter((f) => !manifest.checks[f]);
  const stillInCi = matched.filter((f) => !toRun.includes(f));
  const started = new Date().toISOString();
  let payload: Payload = { ci_burn: { version: 1, payload: 1 }, repo: slug, head_sha: head, tree: treeOf(root, head), base_sha: base, filters: {}, image: {}, tools: {}, started_at: started, finished_at: started };
  const pending = pendingFile(root, head);
  if (opts.signOnly) {
    if (!existsSync(pending)) throw new Error(`--sign-only: no checks kept for ${head.slice(0, 12)}; run \`ci-burn attest\` (or --check-only) first`);
    payload = JSON.parse(readFileSync(pending, "utf8")) as Payload;
    if (payload.head_sha !== head || payload.tree !== treeOf(root, head)) throw new Error("--sign-only: the kept checks are for another commit; run the checks again");
    for (const f of Object.keys(payload.filters)) {
      if (!hashes[f] || payload.filters[f].hash !== hashes[f]) throw new Error(`--sign-only: the kept checks for ${f} no longer match this branch against ${opts.base}; run the checks again`);
    }
    // The verifier measures the age from the time the checks finished, not from the signature: a
    // payload kept past max_age_days would be signed, published and then refused.
    const ageDays = (Date.now() - new Date(payload.finished_at).getTime()) / 86_400_000;
    if (ageDays > manifest.trust.max_age_days) throw new Error(`--sign-only: the kept checks are ${ageDays.toFixed(1)} days old and the manifest trusts ${manifest.trust.max_age_days}; run the checks again`);
    log(`signing the checks kept for ${head.slice(0, 12)}: ${Object.keys(payload.filters).join(", ")}`);
  } else for (const f of toRun) {
    const check = manifest.checks[f];
    log(`${f}: ${files[f].length} changed file(s), hash ${hashes[f].slice(0, 12)}`);
    const res = runCheck(f, check, root, log);
    if (!res.ok) {
      const failed = res.steps.at(-1);
      throw new Error(`${f} failed: \`${failed?.cmd}\` exited ${failed?.exit}; nothing published`);
    }
    payload.filters[f] = { hash: hashes[f], commands_hash: commandsHash(check), files: files[f].length };
    payload.image[f] = res.image;
    payload.tools[f] = res.tools;
  }
  if (!opts.signOnly) payload.finished_at = new Date().toISOString();
  const attestedNow = opts.signOnly ? Object.keys(payload.filters) : toRun;
  if (!attestedNow.length || opts.dryRun) return { payload, attested: attestedNow, skippedNoCheck, stillInCi, refCommit: null };
  // Kept until signed and published: a login that expires costs `--sign-only`, not the checks again.
  writeFileSync(pending, canonical(payload));
  if (opts.checkOnly) { log(`checks kept for ${head.slice(0, 12)}; sign and publish with \`ci-burn attest --sign-only\``); return { payload, attested: attestedNow, skippedNoCheck, stillInCi, refCommit: null }; }

  const dir = mkdtempSync(join(tmpdir(), "ci-burn-"));
  const payloadFile = join(dir, "payload.json");
  const text = canonical(payload);
  writeFileSync(payloadFile, text);
  const published: Record<string, string> = { "payload.json": text };
  if (manifest.trust.mode === "sigstore") {
    log("signing with Sigstore (a browser login, or the link cosign prints; the code is valid for 5 minutes)");
    try {
      published["payload.sigstore.json"] = signBlob(payloadFile, join(dir, "payload.sigstore.json"), { identityToken: opts.identityToken });
    } catch (e) {
      throw new Error(`${e instanceof Error ? e.message : String(e)}. The checks passed and are kept: run \`ci-burn attest --sign-only\` to sign without running them again`);
    }
  }
  const refCommit = publishRef(root, head, published, opts.remote);
  unlinkSync(pending);
  log(`published ${REF_PREFIX}${head} (${refCommit.slice(0, 12)})`);
  const gh = githubRepo(remoteUrl(root, opts.remote));
  if (gh && opts.githubToken) {
    await postStatus(opts.githubToken, gh.owner, gh.repo, head, `attested locally: ${toRun.join(", ")}`, `https://github.com/${gh.owner}/${gh.repo}/tree/${refCommit}`);
    log("commit status ci-burn/attest posted");
  }
  return { payload, attested: attestedNow, skippedNoCheck, stillInCi, refCommit };
}
