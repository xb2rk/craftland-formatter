import assert from "node:assert/strict";
import test from "node:test";

import { OPTIONS as V1_OPTIONS } from "../src/config-registry.mjs";
import {
  OPTIONS,
  ConfigError,
  defaultLeaves,
  validateLeaf,
} from "../src-v2/config/registry.mjs";

test("v2 config registry is at parity with the v1 registry", () => {
  assert.equal(OPTIONS.length, 24);
  assert.deepEqual(OPTIONS, V1_OPTIONS);
});

test("default leaves carry the registry defaults", () => {
  const leaves = defaultLeaves();
  assert.equal(leaves.printWidth, 120);
  assert.equal(leaves["indent.style"], "space");
  assert.equal(leaves["imports.sort"], true);
});

test("validateLeaf rejects unknown options with ConfigError", () => {
  assert.equal(validateLeaf("printWidth", 80, "test"), 80);
  assert.throws(() => validateLeaf("no.such.option", 1, "test"), ConfigError);
});
