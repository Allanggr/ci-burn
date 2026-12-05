// Signing: Sigstore keyless through the cosign CLI (browser login, or the device-flow link when
// headless; in GitHub Actions and other CI, cosign takes the ambient OIDC token). The bundle it
// writes is what the verifier checks with the sigstore library.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function cosignAvailable(): boolean {
  try { execFileSync("cosign", ["version"], { stdio: "ignore" }); return true; } catch { return false; }
}

/** Signs `file`; returns the bundle JSON text. */
export function signBlob(file: string, bundleFile: string, opts: { identityToken?: string } = {}): string {
  if (!cosignAvailable()) throw new Error("cosign is not installed (brew install cosign, or https://docs.sigstore.dev/cosign/system_config/installation/)");
  const args = ["sign-blob", "--yes", "--bundle", bundleFile];
  if (opts.identityToken) args.push("--identity-token", opts.identityToken);
  args.push(file);
  const res = spawnSync("cosign", args, { stdio: "inherit" });
  if (res.status !== 0) throw new Error(`cosign sign-blob failed (exit ${res.status})`);
  return readFileSync(bundleFile, "utf8");
}
