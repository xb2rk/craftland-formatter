import assert from "node:assert/strict";
import test from "node:test";

import {
  OPTIONS,
  ConfigError,
  defaultLeaves,
  nestLeaves,
  optionLeaves,
  validateLeaf,
} from "../src-v2/config/registry.mjs";

// Frozen golden table: the published option contract (path, type, default,
// CLI flag) as shipped by v1. Changing any entry is a breaking config
// change and must update this table deliberately.
const GOLDEN_OPTIONS = [
  ["printWidth", "integer", 120, "--print-width"],
  ["indent.style", "enum", "space", "--indent-style"],
  ["indent.size", "integer", 2, "--indent-size"],
  ["indent.continuation", "integer", 1, "--indent-continuation"],
  ["alignment.collections", "boolean", true, "--align-collections"],
  ["alignment.enums", "boolean", true, "--align-enums"],
  ["alignment.fields", "boolean", true, "--align-fields"],
  ["endOfLine", "enum", "preserve", "--end-of-line"],
  ["finalNewline", "boolean", true, "--final-newline"],
  ["lineBreaks", "enum", "canonical", "--line-breaks"],
  ["wrap.calls", "enum", "preserve", "--wrap-calls"],
  ["wrap.parameters", "enum", "preserve", "--wrap-parameters"],
  ["wrap.collections", "enum", "auto", "--wrap-collections"],
  ["wrap.conditions", "enum", "auto", "--wrap-conditions"],
  ["spacing.operators", "enum", "spaced", "--spacing-operators"],
  ["spacing.assignment", "enum", "inherit", "--spacing-assignment"],
  ["spacing.comma", "enum", "spaced", "--spacing-comma"],
  ["spacing.brackets", "enum", "tight", "--spacing-brackets"],
  ["imports.sort", "boolean", true, "--sort-imports"],
  ["blankLines.maxConsecutive", "integer", 1, "--blank-lines-max"],
  ["blankLines.afterImports", "enum", "always", "--blank-lines-after-imports"],
  ["blankLines.betweenMembers", "enum", "preserve", "--blank-lines-between-members"],
  ["blankLines.betweenFunctions", "enum", "preserve", "--blank-lines-between-functions"],
  ["syntax.canonicalHeaders", "enum", "preserve", "--canonical-headers"],
];

test("config registry matches the frozen published-options golden table", () => {
  assert.equal(OPTIONS.length, 24);
  assert.deepEqual(
    OPTIONS.map((o) => [o.path, o.type, o.default, o.cli]),
    GOLDEN_OPTIONS,
  );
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
