import assert from "node:assert/strict";
import test from "node:test";

// Legacy parity oracle only (expires at Phase 8 cutover); see lex.test.mjs.
import { OPTIONS as V1_OPTIONS } from "../src/config-registry.mjs";
import {
  OPTIONS,
  ConfigError,
  defaultLeaves,
  nestLeaves,
  optionLeaves,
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

test("optionLeaves flattens and validates nested config, nestLeaves rebuilds it", () => {
  const nested = { printWidth: 80, wrap: { calls: "never" }, imports: { sort: false } };
  const leaves = optionLeaves(nested, "test");
  assert.deepEqual(leaves, { printWidth: 80, "wrap.calls": "never", "imports.sort": false });
  assert.deepEqual(nestLeaves(leaves), nested);
});

test("optionLeaves rejects malformed shapes at either level", () => {
  assert.throws(() => optionLeaves(null, "test"), ConfigError);
  assert.throws(() => optionLeaves({ wrap: "never" }, "test"), ConfigError);
  assert.throws(() => optionLeaves({ wrap: { nope: true } }, "test"), ConfigError);
  assert.throws(() => optionLeaves({ printWidth: "wide" }, "test"), ConfigError);
});
