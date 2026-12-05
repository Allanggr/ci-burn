import { test } from "node:test";
import assert from "node:assert/strict";
import { globToRegExp, matchesAny } from "../src/attest/glob.ts";

test("globs match like dorny/paths-filter: ** crosses directories, dot files count, negatives subtract", () => {
  assert.ok(globToRegExp("apps/ts/page-studio/**").test("apps/ts/page-studio/web/src/a.ts"));
  assert.ok(globToRegExp("apps/**").test("apps/.hidden/x"));
  assert.ok(globToRegExp("infra/gke/overlays/*/data-platform/configmap.yaml").test("infra/gke/overlays/prod/data-platform/configmap.yaml"));
  assert.ok(!globToRegExp("infra/gke/overlays/*/x").test("infra/gke/overlays/a/b/x"));
  assert.ok(globToRegExp("scripts/ci/tf-stacks*").test("scripts/ci/tf-stacks.test.mjs"));
  assert.ok(globToRegExp("**/package-lock.json").test("package-lock.json"));
  assert.ok(globToRegExp("**/package-lock.json").test("apps/x/package-lock.json"));
  assert.ok(globToRegExp("apps/ts/mmhc-os/apps/web/src/**/*.tsx").test("apps/ts/mmhc-os/apps/web/src/a/b.tsx"));
  assert.ok(globToRegExp("docs/product_specs/template/shells/os.*").test("docs/product_specs/template/shells/os.html"));
  assert.ok(globToRegExp("src/{a,b}/**").test("src/b/c.ts"));
  assert.ok(!globToRegExp("src/a.ts").test("src/a-ts"));
  assert.ok(matchesAny("apps/x/README.md", ["apps/x/**"]));
  assert.ok(!matchesAny("apps/x/README.md", ["apps/x/**", "!apps/x/**/*.md"]));
  assert.ok(matchesAny("bun.lock", ["bun.lock"]), "a bare name matches at any depth");
});
