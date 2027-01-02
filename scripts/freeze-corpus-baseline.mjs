#!/usr/bin/env node
/**
 * Freeze the v2 corpus baseline (formatter-rewrite plan F0):
 * for every FC source file in the real projects, record the
 * input hash, the formatted-output hash (current core,
 * default config), idempotence, and the lint diagnostic set.
 * The rewrite compares against this manifest; divergences
 * must be classified (fixed legacy bug vs regression) at F3/F4.
 *
 * Usage: node scripts/freeze-corpus-baseline.mjs [--out PATH]
 * Corpus root from $CRAFTLAND_PROJECTS_ROOT (default D:/Craftland Projects).
 * This is a dev-only recorder; runtime never reads the output.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { formatSource } from "../src/format/format.mjs";
import { lintSource } from "../src/lint/engine.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const posix = (p) => p.split(sep).join("/");

const root = process.env.CRAFTLAND_PROJECTS_ROOT ?? "D:/Craftland Projects";
const projectNames = [
  "PlantsVsZombiesFCC",
  "DigAPet",
  "fish-it",
  "LethalRun",
  "plantsvspet",
  "Steal-An-Egg",
];
const stealBuilds = readdirSync(root, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^StealAPet.*-build$/.test(e.name))
  .map((e) => e.name)
  .sort();
if (stealBuilds.length > 0) projectNames.push(stealBuilds[stealBuilds.length - 1]);

function collectFc(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (/\.(fcg|fcc|fct)$/i.test(entry.name)) out.push(full);
    }
  }
  return out.sort();
}

const files = [];
const totals = { files: 0, formatOk: 0, formatFailed: 0, idempotent: 0, lintDiagnostics: 0 };
for (const project of projectNames) {
  const projectRoot = join(root, project);
  const assets = join(projectRoot, "Assets");
  if (!existsSync(assets)) {
    console.log(`skip ${project} (no Assets)`);
    continue;
  }
  for (const full of collectFc(assets)) {
    const rel = posix(relative(projectRoot, full));
    const bytes = readFileSync(full);
    const source = bytes.toString("utf8");
    const kind = /\.fcc$/i.test(full) ? "fcc" : "fcg";
    const entry = {
      project,
      path: rel,
      inputSha256: sha256(bytes),
      outputSha256: null,
      idempotent: null,
      formatDiagnostics: 0,
      lint: [],
    };
    try {
      const formatted = formatSource(source, kind, {});
      entry.formatDiagnostics = formatted.diagnostics?.length ?? 0;
      if (formatted.output != null) {
        entry.outputSha256 = sha256(Buffer.from(formatted.output, "utf8"));
        const again = formatSource(formatted.output, kind, {});
        entry.idempotent = again.output === formatted.output;
        totals.formatOk++;
        if (entry.idempotent) totals.idempotent++;
      } else {
        totals.formatFailed++;
      }
    } catch (error) {
      entry.formatError = String(error?.message ?? error);
      totals.formatFailed++;
    }
    try {
      const { lintResult } = lintSource(source, {}, full);
      entry.lint = (lintResult.diagnostics ?? []).map((d) => ({
        ruleId: d.ruleId,
        severity: d.severity,
        line: d.line,
        column: d.column,
        message: d.message,
      }));
      totals.lintDiagnostics += entry.lint.length;
    } catch (error) {
      entry.lintError = String(error?.message ?? error);
    }
    files.push(entry);
    totals.files++;
  }
  console.log(`${project}: cumulative files=${totals.files}`);
}

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const outPath =
  process.argv.includes("--out")
    ? process.argv[process.argv.indexOf("--out") + 1]
    : fileURLToPath(new URL("../baselines/corpus-v2.json", import.meta.url));
const doc = {
  description:
    "Frozen v2.0.2 formatter outputs over the real-project corpus (rewrite plan F0). Regenerate with node scripts/freeze-corpus-baseline.mjs; compare hashes/diagnostics, classify divergences at F3/F4.",
  formatterVersion: pkg.version,
  corpusRootEnv: "CRAFTLAND_PROJECTS_ROOT",
  projects: projectNames,
  totals,
  files,
};
writeFileSync(outPath, JSON.stringify(doc, null, 1) + "\n");
console.log(`wrote ${outPath}: ${totals.files} files, formatOk=${totals.formatOk}, failed=${totals.formatFailed}, idempotent=${totals.idempotent}, lintDiagnostics=${totals.lintDiagnostics}`);
