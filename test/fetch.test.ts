import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHub } from "../src/audit/github.ts";
import { fetchDataset, windowOf } from "../src/audit/fetch.ts";
import { RunCache } from "../src/audit/cache.ts";

/** A GitHub that serves two runs of one workflow and answers 502 forever for the jobs of run 2. */
function fakeFetch(): typeof fetch {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const run = (id: number) => ({ id, name: "ci", workflow_id: 1, event: "push", status: "completed", conclusion: "success", head_branch: "main", head_sha: `s${id}`, run_attempt: 1, run_number: id, created_at: `${day}T01:00:00Z`, updated_at: `${day}T01:05:00Z`, actor: { login: "a" }, pull_requests: [] });
  const job = { id: 9, name: "test", status: "completed", conclusion: "success", started_at: `${day}T01:00:00Z`, completed_at: `${day}T01:03:00Z`, labels: ["ubuntu-24.04"], run_attempt: 1 };
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const p = url.pathname;
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (p === "/repos/o/r") return ok({ default_branch: "main", private: true });
    if (p === "/repos/o/r/actions/workflows") return ok({ total_count: 1, workflows: [{ id: 1, name: "ci", path: ".github/workflows/ci.yml", state: "active" }] });
    if (p === "/repos/o/r/actions/runs") return ok(url.searchParams.get("created") === day ? { total_count: 2, workflow_runs: [run(1), run(2)] } : { total_count: 0, workflow_runs: [] });
    if (p === "/repos/o/r/actions/workflows/1/runs") throw new Error("per-workflow listing must not be used under the cap");
    if (p === "/repos/o/r/actions/runs/1/jobs") return ok({ total_count: 1, jobs: [job] });
    if (p === "/repos/o/r/actions/runs/2/jobs") return new Response("bad gateway", { status: 502 });
    if (p === "/rate_limit") return ok({ resources: { core: { remaining: 4000, reset: Math.floor(Date.now() / 1000) + 3600 } } });
    if (p === "/repos/o/r/pulls") return ok([]);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

test("a run whose jobs GitHub will not return is left out and named; the report goes on", async () => {
  const gh = new GitHub("t", fakeFetch());
  const cache = new RunCache("o", "r", mkdtempSync(join(tmpdir(), "ci-burn-cache-")));
  const ds = await fetchDataset(gh, "o", "r", windowOf(1), { cache, concurrency: 2 });
  assert.equal(ds.records.length, 1);
  assert.equal(ds.records[0].run.id, 1);
  assert.deepEqual(ds.unreadable.map((u) => [u.id, u.name]), [[2, "ci"]]);
  assert.match(ds.unreadable[0].error, /502/);
  assert.equal(cache.getRun(2), null, "an unread run is not cached, so the next report tries it again");
});
