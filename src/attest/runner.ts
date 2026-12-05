// Runs a check's commands, on the host or inside a Docker image, and records what ran.
import { execFileSync, spawnSync } from "node:child_process";
import type { Check } from "./manifest.ts";

export type RunResult = {
  ok: boolean;
  image: string | null;
  tools: Record<string, string>;
  steps: { cwd: string; cmd: string; exit: number; seconds: number }[];
};

export function toolVersions(tools: string[], image: string | null, repoRoot: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tools) {
    const name = t.split("@")[0];
    try {
      const v = image
        ? execFileSync("docker", ["run", "--rm", "--entrypoint", "sh", image, "-c", `${name} --version 2>&1 | head -1`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        : execFileSync("sh", ["-c", `${name} --version 2>&1 | head -1`], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      out[name] = v.trim();
    } catch {
      out[name] = "not found";
    }
  }
  if (image) {
    try { out.image_digest = execFileSync("docker", ["image", "inspect", image, "--format", "{{index .RepoDigests 0}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* local image without a digest */ }
  }
  return out;
}

/** Runs the check's commands in order, stdout and stderr to the terminal; stops at the first failure. */
export function runCheck(name: string, check: Check, repoRoot: string, log: (s: string) => void): RunResult {
  const image = check.image ?? null;
  const tools = toolVersions(check.tools ?? [], image, repoRoot);
  const steps: RunResult["steps"] = [];
  for (const step of check.run) {
    const cwd = step.cwd ?? "";
    log(`[${name}] ${image ? `(${image}) ` : ""}${cwd || "."}: ${step.cmd}`);
    const started = Date.now();
    const env = { ...process.env, ...(step.env ?? {}), CI: process.env.CI ?? "true", CI_BURN: "1" };
    const res = image
      ? spawnSync("docker", ["run", "--rm", "-v", `${repoRoot}:/work`, "-w", `/work/${cwd}`, ...Object.entries(step.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]), "-e", "CI=true", "-e", "CI_BURN=1", "--entrypoint", "sh", image, "-c", step.cmd], { stdio: "inherit" })
      : spawnSync("sh", ["-c", step.cmd], { cwd: `${repoRoot}/${cwd}`, env, stdio: "inherit" });
    const exit = res.status ?? 1;
    steps.push({ cwd, cmd: step.cmd, exit, seconds: Math.round((Date.now() - started) / 1000) });
    if (exit !== 0) return { ok: false, image, tools, steps };
  }
  return { ok: true, image, tools, steps };
}
