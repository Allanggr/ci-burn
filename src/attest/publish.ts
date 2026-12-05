// Where an attestation lives: a git ref on the repository, `refs/ci-burn/attest/<head sha>`,
// holding payload.json and payload.sigstore.json (so the verifier reads it with the same token
// that reads the code), and a commit status `ci-burn/attest` on the head commit for people.
import { git } from "./git.ts";

export const REF_PREFIX = "refs/ci-burn/attest/";
export const STATUS_CONTEXT = "ci-burn/attest";

/** Writes the files as a one-commit history and pushes it to the ref; returns the commit sha. */
export function publishRef(repoRoot: string, headSha: string, files: Record<string, string>, remote = "origin"): string {
  const entries = Object.entries(files).map(([name, text]) => {
    const blob = git(repoRoot, ["hash-object", "-w", "--stdin"], text);
    return `100644 blob ${blob}\t${name}`;
  });
  const tree = git(repoRoot, ["mktree"], entries.join("\n") + "\n");
  const commit = git(repoRoot, ["-c", "user.name=ci-burn", "-c", "user.email=ci-burn@localhost", "commit-tree", tree, "-m", `ci-burn attestation for ${headSha}`]);
  git(repoRoot, ["push", "--force", "--quiet", remote, `${commit}:${REF_PREFIX}${headSha}`]);
  return commit;
}

/** Fetches the attestation ref for a head sha; null when the remote has none. */
export function fetchRef(repoRoot: string, headSha: string, remote = "origin"): string | null {
  try {
    git(repoRoot, ["fetch", "--quiet", "--no-tags", remote, `+${REF_PREFIX}${headSha}:${REF_PREFIX}${headSha}`]);
    return git(repoRoot, ["rev-parse", `${REF_PREFIX}${headSha}`]);
  } catch {
    return null;
  }
}

export async function postStatus(token: string, owner: string, repo: string, sha: string, description: string, targetUrl: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/statuses/${sha}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ci-burn", "Content-Type": "application/json" },
    body: JSON.stringify({ state: "success", context: STATUS_CONTEXT, description: description.slice(0, 140), target_url: targetUrl }),
  });
  if (!res.ok) throw new Error(`commit status: GitHub ${res.status} ${(await res.text()).slice(0, 200)}`);
}
