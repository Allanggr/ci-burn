// Signing: Sigstore keyless through the cosign CLI (browser login, or the device-flow link when
// headless; in GitHub Actions and other CI, cosign takes the ambient OIDC token). The bundle it
// writes is what the verifier checks with the sigstore library.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function cosignAvailable(): boolean {
  return cosignMajor() !== null;
}

/** cosign's major version, or null when it is not installed. */
export function cosignMajor(): number | null {
  try {
    const out = execFileSync("cosign", ["version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const m = /GitVersion:\s+v?(\d+)/.exec(out);
    return m ? Number(m[1]) : 0;
  } catch {
    return null;
  }
}

/** Signs `file`; returns the bundle JSON text. */
export function signBlob(file: string, bundleFile: string, opts: { identityToken?: string } = {}): string {
  if (!cosignAvailable()) throw new Error("cosign is not installed (brew install cosign, or https://docs.sigstore.dev/cosign/system_config/installation/)");
  const major = cosignMajor() ?? 0;
  // cosign 2 writes the legacy {base64Signature, cert, rekorBundle} file unless asked for the
  // protobuf bundle the sigstore library verifies; cosign 3 writes it by default and dropped the flag.
  const args = ["sign-blob", "--yes", "--bundle", bundleFile, ...(major >= 3 ? [] : ["--new-bundle-format"])];
  if (opts.identityToken) args.push("--identity-token", opts.identityToken);
  args.push(file);
  const res = spawnSync("cosign", args, { stdio: "inherit" });
  if (res.status !== 0) throw new Error(`cosign sign-blob failed (exit ${res.status})`);
  return readFileSync(bundleFile, "utf8");
}
