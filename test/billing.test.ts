import { test } from "node:test";
import assert from "node:assert/strict";
import { billedMinutes, priceRunner, twoCoreEquivalent } from "../src/audit/billing.ts";

test("each job is rounded up to the next whole minute; skipped jobs bill nothing", () => {
  const job = (secs: number, conclusion = "success") => ({ started_at: "2026-12-01T00:00:00Z", completed_at: new Date(Date.UTC(2026, 11, 1, 0, 0, secs)).toISOString(), conclusion });
  assert.equal(billedMinutes(job(10)), 1);
  assert.equal(billedMinutes(job(60)), 1);
  assert.equal(billedMinutes(job(61)), 2);
  assert.equal(billedMinutes(job(0)), 0);
  assert.equal(billedMinutes(job(500, "skipped")), 0);
  assert.equal(billedMinutes({ started_at: null, completed_at: null, conclusion: "success" }), 0);
});

test("runner labels map to the official price table", () => {
  assert.equal(priceRunner(["ubuntu-24.04"]).rate, 0.006);
  assert.equal(priceRunner(["ubuntu-latest"]).rate, 0.006);
  assert.equal(priceRunner(["ubuntu-slim"]).rate, 0.002);
  assert.equal(priceRunner(["ubuntu-24.04-arm"]).rate, 0.005);
  assert.equal(priceRunner(["ubuntu-24-8core"]).rate, 0.022);
  assert.equal(priceRunner(["linux-16-cores"]).rate, 0.042);
  assert.equal(priceRunner(["windows-2022"]).rate, 0.01);
  assert.equal(priceRunner(["macos-15"]).rate, 0.062);
  assert.equal(priceRunner(["macos-15-xlarge"]).rate, 0.102);
  const custom = priceRunner(["my-runner"]);
  assert.equal(custom.known, false);
  assert.equal(custom.rate, 0);
  assert.equal(priceRunner(["my-runner"], { "my-runner": 0.01 }).rate, 0.01);
  assert.equal(priceRunner(["self-hosted", "linux"]).family, "self-hosted");
});

test("2-core equivalent scales by price", () => {
  assert.ok(Math.abs(twoCoreEquivalent(10, priceRunner(["ubuntu-24-8core"])) - (10 * 0.022) / 0.006) < 1e-9);
  assert.equal(twoCoreEquivalent(10, priceRunner(["unknown-label"])), 10);
});
