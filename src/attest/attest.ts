// `ci-burn attest`: run the checks of the filters this branch touches, sign what ran, publish it.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, githubRepo, headSha, mergeBase, patchHash, remoteUrl, treeOf, type Changed } from "./git.ts";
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
  log?: (s: string) => void;
};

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
  const payload: Payload = { ci_burn: { version: 1, payload: 1 }, repo: slug, head_sha: head, tree: treeOf(root, head), base_sha: base, filters: {}, image: {}, tools: {}, started_at: started, finished_at: started };
  for (const f of toRun) {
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
  payload.finished_at = new Date().toISOString();
  if (!toRun.length || opts.dryRun) return { payload, attested: toRun, skippedNoCheck, stillInCi, refCommit: null };

  const dir = mkdtempSync(join(tmpdir(), "ci-burn-"));
  const payloadFile = join(dir, "payload.json");
  const text = canonical(payload);
  writeFileSync(payloadFile, text);
  const published: Record<string, string> = { "payload.json": text };
  if (manifest.trust.mode === "sigstore") {
    log("signing with Sigstore (a browser login, or the link cosign prints)");
    published["payload.sigstore.json"] = signBlob(payloadFile, join(dir, "payload.sigstore.json"), { identityToken: opts.identityToken });
  }
  const refCommit = publishRef(root, head, published, opts.remote);
  log(`published ${REF_PREFIX}${head} (${refCommit.slice(0, 12)})`);
  const gh = githubRepo(remoteUrl(root, opts.remote));
  if (gh && opts.githubToken) {
    await postStatus(opts.githubToken, gh.owner, gh.repo, head, `attested locally: ${toRun.join(", ")}`, `https://github.com/${gh.owner}/${gh.repo}/tree/${refCommit}`);
    log("commit status ci-burn/attest posted");
  }
  return { payload, attested: toRun, skippedNoCheck, stillInCi, refCommit };
}
