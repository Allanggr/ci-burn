// The GitHub REST client the audit needs: token from the environment or `gh auth token`,
// pagination, a wait when the rate limit is spent, and the listing of runs per workflow and
// per day (the repository-level listing stops at 1,000 runs and, in our tests, ignored
// `created=`; the per-workflow one honours it).
import { execFileSync } from "node:child_process";
import type { Job, Run } from "./cache.ts";

const API = "https://api.github.com";

export function githubToken(): string {
  const env = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (env) return env;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error("no token: set GITHUB_TOKEN, or sign in with `gh auth login`");
  }
}

export type Fetcher = typeof fetch;

export class GitHub {
  calls = 0;
  waits = 0;
  private readonly token: string;
  private readonly fetchImpl: Fetcher;
  readonly log: (s: string) => void;
  constructor(token: string, fetchImpl: Fetcher = fetch, log: (s: string) => void = () => {}) {
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.log = log;
  }

  async json<T>(path: string, params: Record<string, string | number> = {}): Promise<{ data: T; headers: Headers }> {
    const url = new URL(path.startsWith("http") ? path : API + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 6; attempt++) {
      this.calls++;
      const res = await this.fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "ci-burn",
        },
      });
      if (res.ok) return { data: (await res.json()) as T, headers: res.headers };
      const remaining = res.headers.get("x-ratelimit-remaining");
      const reset = Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000;
      const retryAfter = Number(res.headers.get("retry-after") ?? 0) * 1000;
      if ((res.status === 403 || res.status === 429) && (remaining === "0" || retryAfter > 0)) {
        const wait = Math.max(retryAfter, reset - Date.now(), 5_000) + 1_000;
        this.waits++;
        this.log(`rate limit: waiting ${Math.round(wait / 1000)} s`);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      if (res.status >= 500 && attempt < 5) {
        // GitHub answers 502 or 504 now and then on a single run's jobs; back off up to half a minute.
        await new Promise((r) => setTimeout(r, Math.min(30_000, 3_000 * 2 ** attempt)));
        continue;
      }
      throw new Error(`GitHub ${res.status} for ${url.pathname}: ${(await res.text()).slice(0, 200)}`);
    }
    throw new Error(`GitHub: gave up on ${url.pathname}`);
  }

  /** Every page of a list endpoint whose body is `{ [key]: T[] , total_count }`. */
  async *pages<T>(path: string, key: string, params: Record<string, string | number> = {}): AsyncGenerator<{ items: T[]; total: number }> {
    for (let page = 1; ; page++) {
      const { data } = await this.json<Record<string, unknown>>(path, { ...params, per_page: 100, page });
      const items = (data[key] as T[]) ?? [];
      const total = Number(data.total_count ?? items.length);
      yield { items, total };
      if (items.length < 100 || page * 100 >= total) return;
    }
  }

  /** Calls left in this hour's core quota and the minutes until it resets. Free: does not count. */
  async rateLimit(): Promise<{ remaining: number; resetInMinutes: number }> {
    const { data } = await this.json<{ resources: { core: { remaining: number; reset: number } } }>("/rate_limit");
    return { remaining: data.resources.core.remaining, resetInMinutes: Math.max(0, Math.ceil((data.resources.core.reset * 1000 - Date.now()) / 60_000)) };
  }

  async repo(owner: string, repo: string): Promise<{ default_branch: string; private: boolean }> {
    return (await this.json<{ default_branch: string; private: boolean }>(`/repos/${owner}/${repo}`)).data;
  }

  async workflows(owner: string, repo: string): Promise<{ id: number; name: string; path: string; state: string }[]> {
    const out: { id: number; name: string; path: string; state: string }[] = [];
    for await (const p of this.pages<{ id: number; name: string; path: string; state: string }>(`/repos/${owner}/${repo}/actions/workflows`, "workflows")) out.push(...p.items);
    return out;
  }

  /**
   * Runs created on one UTC day: the repository's listing (one call per 100 runs; `created=<day>` is
   * honoured there, a range is not: it answers the 2,500 cap), or one workflow's when `workflowId`
   * is given. `truncated` when GitHub's 1,000-run cap on a listing cut it.
   */
  async runsOfDay(owner: string, repo: string, day: string, workflowId?: number): Promise<{ runs: Run[]; truncated: boolean }> {
    const runs: Run[] = [];
    let total = 0;
    const path = workflowId === undefined ? `/repos/${owner}/${repo}/actions/runs` : `/repos/${owner}/${repo}/actions/workflows/${workflowId}/runs`;
    for await (const p of this.pages<Run>(path, "workflow_runs", { created: day })) {
      runs.push(...p.items);
      total = p.total;
      if (runs.length >= 1000) break;
    }
    return { runs, truncated: total > 1000 };
  }

  async jobs(owner: string, repo: string, runId: number): Promise<Job[]> {
    const out: Job[] = [];
    for await (const p of this.pages<Job>(`/repos/${owner}/${repo}/actions/runs/${runId}/jobs`, "jobs", { filter: "all" })) out.push(...p.items);
    return out;
  }

  /** Pull requests touched since `since` (ISO), newest first, for the run-to-PR join. */
  async pullsSince(owner: string, repo: string, since: string): Promise<Pull[]> {
    const out: Pull[] = [];
    for (let page = 1; ; page++) {
      const { data } = await this.json<Pull[]>(`/repos/${owner}/${repo}/pulls`, { state: "all", sort: "updated", direction: "desc", per_page: 100, page });
      out.push(...data);
      if (data.length < 100 || data[data.length - 1].updated_at < since) break;
    }
    return out;
  }
}

export type Pull = {
  number: number;
  user: { login: string; type?: string } | null;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  head: { ref: string; sha: string };
  base: { ref: string };
};

/** Run up to `limit` tasks at once. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** UTC days from `since` (inclusive) to today (inclusive), as YYYY-MM-DD. */
export function daysBetween(since: Date, until = new Date()): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()));
  const end = Date.UTC(until.getUTCFullYear(), until.getUTCMonth(), until.getUTCDate());
  while (d.getTime() <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
