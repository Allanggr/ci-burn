// `ci-burn verify`: in the pull request's CI, with a read-only token and no secrets. Reads the
// attestation ref for the head, checks the signature against the manifest AT THE BASE BRANCH'S TIP
// (the pull request cannot weaken the checks or add an identity, and a revocation on the base
// reaches every open PR at its next run), recomputes every hash, and
// prints the filters that may be skipped. Any doubt means "not attested": the jobs run.
import { verify as sigstoreVerify, type Bundle } from "sigstore";
import { fetchRef, REF_PREFIX } from "../attest/publish.ts";
import { git, headSha, mergeBase, show } from "../attest/git.ts";
import { commandsHash, MANIFEST_FILE, parseManifest, type Manifest } from "../attest/manifest.ts";
import { filterHashes } from "../attest/attest.ts";
import type { Payload } from "../attest/payload.ts";

export type VerifyOptions = {
  repoRoot: string;
  base: string; // base ref or sha
  head?: string;
  remote?: string;
  /** github-token mode: the login that posted the commit status, as GitHub reports it (the caller reads the status). */
  statusCreator?: string | null;
  now?: Date;
  log?: (s: string) => void;
  /** Tests: replaces the Sigstore verification. */
  bundleVerifier?: (bundle: Bundle, artifact: Buffer, trust: Manifest["trust"]) => Promise<string>;
};

export type VerifyResult = { attested: Record<string, string>; rejected: string[]; identity: string | null };

/** Verifies a Sigstore bundle against the manifest's issuer and identities; returns the identity that signed. */
export async function verifyBundle(bundle: Bundle, artifact: Buffer, trust: Manifest["trust"]): Promise<string> {
  const errors: string[] = [];
  for (const id of trust.identities) {
    const anchored = `^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    try {
      await sigstoreVerify(bundle, artifact, id.includes("@") ? { certificateIssuer: trust.issuer, certificateIdentityEmail: anchored } : { certificateIssuer: trust.issuer, certificateIdentityURI: anchored });
      return id;
    } catch (e) {
      errors.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(`no listed identity signed this attestation (${errors.join("; ")})`);
}

export async function verifyAttestation(opts: VerifyOptions): Promise<VerifyResult> {
  const log = opts.log ?? ((s: string) => process.stderr.write(`ci-burn: ${s}\n`));
  const root = opts.repoRoot;
  const head = opts.head ?? headSha(root);
  const rejected: string[] = [];
  const none = (why: string): VerifyResult => { log(`not attested: ${why}`); return { attested: {}, rejected: [why], identity: null }; };

  const base = mergeBase(root, opts.base, head);
  // The manifest comes from the TIP of the base branch, not the merge-base: the PR cannot change it
  // for itself either way, and a revoked identity or a tightened check takes effect on every open
  // PR at its next run, not only on PRs rebased after the change. The hashes use the merge-base.
  const manifestText = show(root, opts.base, MANIFEST_FILE);
  if (!manifestText) return none(`${MANIFEST_FILE} is not on ${opts.base}`);
  let manifest: Manifest;
  try { manifest = parseManifest(manifestText); } catch (e) { return none(`${MANIFEST_FILE} on ${opts.base}: ${e instanceof Error ? e.message : String(e)}`); }

  const refCommit = fetchRef(root, head, opts.remote);
  if (!refCommit) return none(`no ${REF_PREFIX}${head} on the remote`);
  const payloadText = show(root, refCommit, "payload.json");
  if (!payloadText) return none("the attestation ref has no payload.json");
  let payload: Payload;
  try { payload = JSON.parse(payloadText) as Payload; } catch { return none("payload.json is not JSON"); }
  if (payload.head_sha !== head) return none(`payload is for ${payload.head_sha?.slice(0, 12)}, not ${head.slice(0, 12)}`);
  const age = ((opts.now ?? new Date()).getTime() - new Date(payload.finished_at).getTime()) / 86_400_000;
  if (!(age >= -0.1 && age <= manifest.trust.max_age_days)) return none(`attestation is ${age.toFixed(1)} days old, max ${manifest.trust.max_age_days}`);

  let identity: string | null = null;
  if (manifest.trust.mode === "sigstore") {
    const bundleText = show(root, refCommit, "payload.sigstore.json");
    if (!bundleText) return none("the attestation ref has no payload.sigstore.json");
    let bundle: Bundle;
    try { bundle = JSON.parse(bundleText) as Bundle; } catch { return none("payload.sigstore.json is not JSON"); }
    try {
      identity = await (opts.bundleVerifier ?? verifyBundle)(bundle, Buffer.from(payloadText), manifest.trust);
    } catch (e) {
      return none(e instanceof Error ? e.message : String(e));
    }
  } else {
    if (!opts.statusCreator) return none("github-token mode: no ci-burn/attest commit status on the head");
    if (!manifest.trust.identities.includes(opts.statusCreator)) return none(`github-token mode: status by ${opts.statusCreator}, not a listed identity`);
    identity = opts.statusCreator;
  }
  log(`signed by ${identity}`);

  // The manifest at the base decides the filters and the commands; the payload must match it.
  const { hashes } = filterHashes(root, manifest, base, head, opts.base);
  const attested: Record<string, string> = {};
  for (const [f, a] of Object.entries(payload.filters ?? {})) {
    const check = manifest.checks[f];
    if (!check) { rejected.push(`${f}: no check in the base's manifest`); continue; }
    if (a.commands_hash !== commandsHash(check)) { rejected.push(`${f}: the commands differ from the base's manifest`); continue; }
    if (!hashes[f]) { rejected.push(`${f}: this branch does not touch it`); continue; }
    if (a.hash !== hashes[f]) { rejected.push(`${f}: patch hash ${a.hash.slice(0, 12)} is not this head's ${hashes[f].slice(0, 12)}`); continue; }
    attested[f] = a.hash;
  }
  for (const r of rejected) log(`rejected ${r}`);
  log(`attested: ${Object.keys(attested).join(", ") || "none"}`);
  return { attested, rejected, identity };
}

/** The head of a pull request in GitHub Actions: the PR's head sha, not the merge commit. */
export function ciHead(): string | undefined {
  return process.env.CI_BURN_HEAD ?? process.env.PR_HEAD_SHA ?? undefined;
}

export { git };
