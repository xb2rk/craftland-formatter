import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { findLintConfigFile, loadLintConfig, loadLintConfigFile, clearLintConfigCache } from "../src-v2/service/lint-config.mjs";
import { applyBaseline, entriesFromResults, baselineFileKey } from "../src-v2/lint/baseline.mjs";
import { BUILTIN_RULES } from "../src-v2/lint/rules/index.mjs";

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fclint-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("lint config: discovers .fclint.json upward and validates severities", (t) => {
  clearLintConfigCache();
  const root = makeTempDir(t);
  const nested = path.join(root, "a", "b", "c");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(root, ".fclint.json"), JSON.stringify({
    rules: { "no-unused-imports": "error", "no-empty-block": "off" },
  }));

  assert.equal(findLintConfigFile(nested), path.join(root, ".fclint.json"));
  const config = loadLintConfig(path.join(nested, "Any.fcg"));
  assert.deepEqual(config.rules, { "no-unused-imports": "error", "no-empty-block": "off" });
  assert.ok(config.configPath.endsWith(".fclint.json"));
});

test("lint config: missing config yields empty rules, explicit file loads directly", (t) => {
  clearLintConfigCache();
  const root = makeTempDir(t);
  assert.deepEqual(loadLintConfig(root), { rules: {}, configPath: null });

  const explicit = path.join(root, "custom.json");
  fs.writeFileSync(explicit, JSON.stringify({ rules: { "no-self-compare": "error" } }));
  assert.deepEqual(loadLintConfigFile(explicit).rules, { "no-self-compare": "error" });
});

test("lint config: unknown rule IDs and bad severities fail fast", (t) => {
  clearLintConfigCache();
  const root = makeTempDir(t);
  const bad = path.join(root, ".fclint.json");
  fs.writeFileSync(bad, JSON.stringify({ rules: { "no-such-rule": "warn" } }));
  assert.throws(() => loadLintConfigFile(bad), /unknown rule 'no-such-rule'/);

  fs.writeFileSync(bad, JSON.stringify({ rules: { "no-unused-imports": "fatal" } }));
  assert.throws(() => loadLintConfigFile(bad), /severity must be off\|warn\|error/);
});

test("baseline: entries round-trip and suppression recomputes counts", () => {
  const cwd = process.cwd();
  const results = [{
    filePath: path.join(cwd, "Assets", "Scripts", "A.fcg"),
    diagnostics: [
      { ruleId: "no-unused-imports", severity: "warn", message: "Import 'X' is declared but its symbols are never used in this file." },
      { ruleId: "no-zero-step-for-loop", severity: "error", message: "For loop step is 0." },
    ],
    errorCount: 1,
    warningCount: 1,
  }];
  const entries = entriesFromResults(results, cwd);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].file, "Assets/Scripts/A.fcg");

  const onlyWarningsBaselined = entries.filter((e) => e.ruleId === "no-unused-imports");
  const { results: kept, suppressed } = applyBaseline(results, onlyWarningsBaselined, cwd);
  assert.equal(suppressed, 1);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].errorCount, 1, "non-baselined error must remain");
  assert.equal(kept[0].warningCount, 0);
  assert.equal(kept[0].diagnostics[0].ruleId, "no-zero-step-for-loop");

  const allBaselined = applyBaseline(results, entries, cwd);
  assert.equal(allBaselined.suppressed, 2);
  assert.equal(allBaselined.results.length, 0, "fully baselined files drop out of results");
});

test("baseline: file keys are cwd-relative with forward slashes", () => {
  const cwd = process.cwd();
  assert.equal(
    baselineFileKey(path.join(cwd, "Assets", "A.fcg"), cwd),
    "Assets/A.fcg",
  );
});

test("registry: generated lint-rules.json matches BUILTIN_RULES metadata", async () => {
  const registryUrl = new URL("../registry/lint-rules.json", import.meta.url);
  assert.ok(fs.existsSync(registryUrl), "registry/lint-rules.json must exist (run node scripts/gen-lint-registry.mjs)");
  const registry = JSON.parse(fs.readFileSync(registryUrl, "utf8"));
  assert.equal(registry.version, 1);
  const byId = new Map(registry.rules.map((r) => [r.id, r]));
  assert.equal(byId.size, BUILTIN_RULES.length, "registry must list every built-in rule exactly once");
  for (const rule of BUILTIN_RULES) {
    const entry = byId.get(rule.id);
    assert.ok(entry, `registry missing rule ${rule.id}`);
    assert.equal(entry.defaultSeverity, rule.defaultSeverity, `${rule.id} severity drift`);
    assert.equal(entry.description, rule.description, `${rule.id} description drift`);
    assert.ok(rule.meta, `${rule.id} must declare meta (category/tier/officialOverlap) for the registry`);
    assert.equal(entry.category, rule.meta.category, `${rule.id} category drift`);
    assert.equal(entry.tier, rule.meta.tier, `${rule.id} tier drift`);
  }
});
