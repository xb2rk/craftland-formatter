#!/usr/bin/env node
/**
 * Generate registry/lint-rules.json from the built-in lint rule metadata.
 *
 * The registry is the cross-tool contract: fc-format (JS) owns the code
 * rules below, project-check (Go, ../../project-check-v2) owns data/project
 * checks with its own diagnostic codes, and the registry documents the
 * boundary so neither side invents overlapping IDs. Severity or metadata
 * changes must be regenerated here and committed with the rule change;
 * tests/lint-config.test.mjs fails on drift.
 *
 * Usage: node scripts/gen-lint-registry.mjs [--check]
 *   --check  exit 1 when the committed registry differs from the rules.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_RULES } from "../src/lint/rules/index.mjs";

// Rules whose diagnostics carry an autofix today. Kept explicit (not
// sniffed from source text) so adding a fix is a reviewed registry change.
const FIXABLE = new Set(["no-unused-imports", "no-duplicate-imports"]);

const registry = {
  version: 1,
  tool: "fc-format",
  generatedBy: "scripts/gen-lint-registry.mjs",
  note: [
    "Code rules are owned by fc-format (JS). Data/project checks",
    "(localization, csv, metadata, asset_size, registration, git, compile)",
    "are owned by project-check v2 (Go) with their own code namespace;",
    "see ../../project-check-v2/docs/checks-and-codes.md.",
    "officialOverlap: whether the official ffugclanguage LSP servers may",
    "already report the same issue (editor dedupe policy input).",
  ].join(" "),
  rules: BUILTIN_RULES
    .map((rule) => ({
      id: rule.id,
      description: rule.description,
      defaultSeverity: rule.defaultSeverity,
      category: rule.meta?.category ?? "correctness",
      tier: rule.meta?.tier ?? "B",
      officialOverlap: rule.meta?.officialOverlap ?? "possible",
      stockCode: rule.meta?.stockCode ?? null,
      fixable: FIXABLE.has(rule.id),
    }))
    .sort((a, b) => a.id.localeCompare(b.id)),
};

const outPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "registry", "lint-rules.json");
const rendered = JSON.stringify(registry, null, 2) + "\n";

if (process.argv.includes("--check")) {
  const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : "";
  const norm = (s) => s.replace(/\r\n/g, "\n");
  if (norm(current) !== norm(rendered)) {
    console.error(`Registry drift: ${outPath} is stale. Run: node scripts/gen-lint-registry.mjs`);
    process.exit(1);
  }
  console.log("Registry up to date.");
} else {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, rendered, "utf8");
  console.log(`Wrote ${outPath} (${registry.rules.length} rules).`);
}
