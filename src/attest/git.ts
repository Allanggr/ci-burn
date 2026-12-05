// Git, through the CLI: what changed since the base, and the hash of a filter's patch.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

export function git(cwd: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 }).replace(/\n$/, "");
}

export function headSha(cwd: string): string { return git(cwd, ["rev-parse", "HEAD"]); }
export function treeOf(cwd: string, rev = "HEAD"): string { return git(cwd, ["rev-parse", `${rev}^{tree}`]); }
export function mergeBase(cwd: string, base: string, head = "HEAD"): string { return git(cwd, ["merge-base", base, head]); }

export type Changed = { status: string; path: string };

/** Files the head changed since the merge-base: status letter and path (renames as delete + add). */
export function changedFiles(cwd: string, base: string, head = "HEAD"): Changed[] {
  const out = git(cwd, ["diff", "--name-status", "--no-renames", "-z", base, head]);
  const parts = out.split("\0").filter(Boolean);
  const files: Changed[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i][0], path: parts[i + 1] });
  return files;
}

/**
 * The hash of the head's own patch over `paths`, stable across a merge of the base: per file its
 * status and the unified diff with zero context and without the `index` line (blob ids change when
 * the base moves, the change does not). A binary file hashes its blob id instead.
 */
export function patchHash(cwd: string, base: string, head: string, files: Changed[], salt = ""): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    h.update(`${f.status} ${f.path}\n`);
    const diff = git(cwd, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U0", "--src-prefix=a/", "--dst-prefix=b/", base, head, "--", f.path]);
    if (/^Binary files /m.test(diff) || !diff) {
      const blob = f.status === "D" ? "" : git(cwd, ["rev-parse", `${head}:${f.path}`]);
      h.update(`blob ${blob}\n`);
    } else {
      h.update(diff.split("\n").filter((l) => !l.startsWith("index ")).join("\n") + "\n");
    }
  }
  h.update(`salt ${salt}\n`);
  return h.digest("hex");
}

/** A file's content at a revision, or null when absent. */
export function show(cwd: string, rev: string, path: string): string | null {
  try { return git(cwd, ["show", `${rev}:${path}`]); } catch { return null; }
}

export function remoteUrl(cwd: string, remote = "origin"): string { return git(cwd, ["remote", "get-url", remote]); }

/** owner/repo from an https or ssh GitHub remote; null for another host. */
export function githubRepo(url: string): { owner: string; repo: string } | null {
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
  return m ? { owner: m[1], repo: m[2] } : null;
}
