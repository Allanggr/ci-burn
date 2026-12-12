// .ci-burn.yml: what a repository lets a local run stand for, and whom it trusts.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { show } from "./git.ts";

export type Trust = {
  mode: "sigstore" | "github-token";
  issuer: string; // Sigstore certificate issuer, e.g. https://github.com/login/oauth (interactive GitHub login) or https://token.actions.githubusercontent.com
  identities: string[]; // emails or URIs in the certificate's SAN; logins in github-token mode
  max_age_days: number;
};

export type Check = {
  /** Tools whose `--version` the payload records (node, bun, python3, docker). */
  tools?: string[];
  /** A Docker image: every command runs inside it, the repository mounted at /work. Without it, on the host. */
  image?: string;
  run: { cwd?: string; cmd: string; env?: Record<string, string> }[];
};

export type Manifest = {
  version: 1;
  trust: Trust;
  filters?: Record<string, string[]>;
  filters_from?: string;
  checks: Record<string, Check>;
};

export const MANIFEST_FILE = ".ci-burn.yml";

export function parseManifest(text: string): Manifest {
  const m = parse(text) as Partial<Manifest>;
  if (m?.version !== 1) throw new Error(`${MANIFEST_FILE}: version must be 1`);
  const t = m.trust ?? ({} as Partial<Trust>);
  if (t.mode !== "sigstore" && t.mode !== "github-token") throw new Error(`${MANIFEST_FILE}: trust.mode must be sigstore or github-token`);
  if (!Array.isArray(t.identities) || t.identities.length === 0) throw new Error(`${MANIFEST_FILE}: trust.identities must list at least one identity`);
  if (t.mode === "sigstore" && !t.issuer) throw new Error(`${MANIFEST_FILE}: trust.issuer is required in sigstore mode`);
  if (!m.checks || typeof m.checks !== "object") throw new Error(`${MANIFEST_FILE}: checks is required`);
  for (const [name, c] of Object.entries(m.checks)) {
    if (!Array.isArray(c?.run) || c.run.length === 0 || c.run.some((r) => typeof r?.cmd !== "string")) throw new Error(`${MANIFEST_FILE}: checks.${name}.run must be a list of {cmd, cwd?}`);
  }
  return {
    version: 1,
    trust: { mode: t.mode, issuer: t.issuer ?? "", identities: t.identities.map(String), max_age_days: Number(t.max_age_days ?? 7) },
    filters: m.filters,
    filters_from: m.filters_from,
    checks: m.checks as Record<string, Check>,
  };
}

/** The manifest at a revision (the base branch's tip: what the verifier will read), or the working tree's without one. */
export function readManifest(repoRoot: string, rev?: string): Manifest {
  if (rev) {
    const text = show(repoRoot, rev, MANIFEST_FILE);
    if (text === null) throw new Error(`${MANIFEST_FILE} is not on ${rev}: the base branch has no attestation manifest`);
    return parseManifest(text);
  }
  const p = `${repoRoot}/${MANIFEST_FILE}`;
  if (!existsSync(p)) throw new Error(`${MANIFEST_FILE} not found at the repository root`);
  return parseManifest(readFileSync(p, "utf8"));
}

/** What a check does, hashed: a verifier compares it with the manifest at the base commit. */
export function commandsHash(check: Check): string {
  return createHash("sha256").update(JSON.stringify({ tools: check.tools ?? [], image: check.image ?? "", run: check.run.map((r) => ({ cwd: r.cwd ?? "", cmd: r.cmd, env: r.env ?? {} })) })).digest("hex");
}
