// Finished runs never change, so each one (run + jobs) is cached once by id, and each
// (workflow, day) listing of a past day is cached too. A second report over the same days
// costs no API calls.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Job = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  labels: string[];
  run_attempt?: number;
  runner_name?: string | null;
};

export type Run = {
  id: number;
  name: string;
  workflow_id: number;
  path?: string;
  event: string;
  status: string;
  conclusion: string | null;
  head_branch: string | null;
  head_sha: string;
  run_attempt: number;
  run_number: number;
  created_at: string;
  run_started_at?: string;
  updated_at: string;
  actor?: { login: string; type?: string } | null;
  triggering_actor?: { login: string; type?: string } | null;
  pull_requests?: { number: number }[] | null;
};

export type RunRecord = { run: Run; jobs: Job[] };

export class RunCache {
  readonly dir: string;
  constructor(owner: string, repo: string, root = process.env.CI_BURN_CACHE ?? defaultRoot()) {
    this.dir = join(root, owner, repo);
    mkdirSync(join(this.dir, "runs"), { recursive: true });
    mkdirSync(join(this.dir, "days"), { recursive: true });
  }
  getRun(id: number): RunRecord | null {
    const p = join(this.dir, "runs", `${id}.json`);
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as RunRecord) : null;
  }
  putRun(rec: RunRecord): void {
    writeFileSync(join(this.dir, "runs", `${rec.run.id}.json`), JSON.stringify(rec));
  }
  /** Run ids listed for a day (workflowId 0: the whole repository), when that day is finished and was listed before. */
  getDay(workflowId: number, day: string): number[] | null {
    const p = join(this.dir, "days", `${workflowId}-${day}.json`);
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as number[]) : null;
  }
  putDay(workflowId: number, day: string, ids: number[]): void {
    writeFileSync(join(this.dir, "days", `${workflowId}-${day}.json`), JSON.stringify(ids));
  }
  cachedRunCount(): number {
    return readdirSync(join(this.dir, "runs")).length;
  }
}

function defaultRoot(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "ci-burn");
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ci-burn");
}
