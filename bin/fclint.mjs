#!/usr/bin/env node

/**
 * @fileoverview Standalone CLI runner for the Craftland FC Linter (v2 core).
 *
 * Scans `.fcg`/`.fcc` files through a shared WorkspaceIndex so semantic
 * rules resolve imports, and reports stylish or JSON diagnostics with
 * the documented 0/1/2 exit contract.
 */

import * as fs from "node:fs";
import { dirname, resolve } from "node:path";
import { discoverFiles } from "../src/service/cli.mjs";
import { lintSource, applySafeLintFixes } from "../src/lint/engine.mjs";
import { loadLintConfig, loadLintConfigFile } from "../src/service/lint-config.mjs";
import { applyBaseline, entriesFromResults } from "../src/lint/baseline.mjs";
import { WorkspaceIndex } from "../src/symbols/index.mjs";
import { createFsHost } from "../src/service/fs-host.mjs";

function printHelp() {
  console.log(`
Usage: fclint [options] <file|dir...>
       fclint --stdin-filepath PATH [options] < source.fcg

Options:
  --format <stylish|json>   Output format (default: stylish)
  --max-warnings <number>   Number of warnings to trigger non-zero exit code (default: unlimited)
  --config <path>           Lint config (.fclint.json); default: discover upward from first path
  --baseline <path>         Suppress diagnostics recorded in a baseline file (see --baseline-update)
  --baseline-update <path>  (Re)write baseline from current diagnostics, then lint against it
  --stdin-filepath <path>   Lint stdin as PATH (single source; no file/dir args)
  --fix                     Apply safe lint fixes in place (no stdin mode)
  --help                    Show this help message
  --version                 Show version

Exit codes: 0 = clean (errors=0 and warnings within limit), 1 = lint errors
or warning limit exceeded, 2 = usage/config/tool errors. Parse errors are
reported as error diagnostics and fail the run.
`);
}

function packageVersion() {
  for (const rel of ["../package.json", "../../package.json"]) {
    try {
      return JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), "utf8")).version;
    } catch {
      // try next layout
    }
  }
  return "0.0.0";
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printHelp();
    process.exit(args.length === 0 ? 2 : 0);
  }

  if (args.includes("--version") || args.includes("-v")) {
    console.log(`fclint v${packageVersion()}`);
    process.exit(0);
  }

  let format = "stylish";
  let maxWarnings = -1;
  let configPath = null;
  let baselinePath = null;
  let baselineUpdatePath = null;
  let stdinPath = null;
  let fix = false;
  const paths = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--format") format = args[++i];
    else if (arg.startsWith("--format=")) format = arg.slice("--format=".length);
    else if (arg === "--max-warnings") maxWarnings = parseInt(args[++i], 10);
    else if (arg.startsWith("--max-warnings=")) maxWarnings = parseInt(arg.slice("--max-warnings=".length), 10);
    else if (arg === "--config") configPath = args[++i];
    else if (arg.startsWith("--config=")) configPath = arg.slice("--config=".length);
    else if (arg === "--baseline") baselinePath = args[++i];
    else if (arg.startsWith("--baseline=")) baselinePath = arg.slice("--baseline=".length);
    else if (arg === "--baseline-update") baselineUpdatePath = args[++i];
    else if (arg.startsWith("--baseline-update=")) baselineUpdatePath = arg.slice("--baseline-update=".length);
    else if (arg === "--stdin-filepath") stdinPath = args[++i];
    else if (arg.startsWith("--stdin-filepath=")) stdinPath = arg.slice("--stdin-filepath=".length);
    else if (arg === "--fix") fix = true;
    else if (!arg.startsWith("--")) paths.push(arg);
    else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }

  if (stdinPath && (paths.length > 0 || baselineUpdatePath || fix)) {
    console.error("Error: --stdin-filepath cannot be combined with file/dir args, --baseline-update, or --fix.");
    process.exit(2);
  }

  if (!stdinPath && paths.length === 0) {
    console.error("Error: At least one file or directory path is required.");
    process.exit(2);
  }

  let lintConfig;
  try {
    const configRoot = stdinPath ? resolve(stdinPath) : paths[0];
    lintConfig = configPath
      ? loadLintConfigFile(resolve(configPath))
      : loadLintConfig(configRoot);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const lintOptions = { rules: lintConfig.rules };

  if (stdinPath) {
    const file = resolve(stdinPath);
    const source = await readStdinText();
    const index = new WorkspaceIndex(createFsHost(file));
    index.setFile(file, source);
    const { lintResult } = lintSource(source, lintOptions, file, index);
    const results = lintResult.diagnostics.length > 0 ? [{
      filePath: file,
      diagnostics: lintResult.diagnostics,
      errorCount: lintResult.errorCount,
      warningCount: lintResult.warningCount,
    }] : [];

    let totalErrors = lintResult.errorCount;
    let totalWarnings = lintResult.warningCount;

    if (baselinePath) {
      let entries;
      try {
        entries = JSON.parse(fs.readFileSync(resolve(baselinePath), "utf8"));
      } catch (err) {
        console.error(`Cannot read baseline ${baselinePath}: ${err.message}`);
        process.exit(2);
      }
      const applied = applyBaseline(results, entries);
      results.length = 0;
      results.push(...applied.results);
      totalErrors = 0;
      totalWarnings = 0;
      for (const r of results) {
        totalErrors += r.errorCount;
        totalWarnings += r.warningCount;
      }
      if (applied.suppressed > 0) console.error(`Baseline suppressed ${applied.suppressed} diagnostic(s).`);
    }

    if (format === "json") {
      console.log(JSON.stringify(results, null, 2));
    } else {
      for (const res of results) {
        console.log(`\n${res.filePath}`);
        for (const diag of res.diagnostics) {
          const pos = `${diag.line}:${diag.column}`.padEnd(8);
          const sev = diag.severity === "error" ? "\x1b[31merror\x1b[0m" : "\x1b[33mwarning\x1b[0m";
          const rule = `\x1b[90m${diag.ruleId}\x1b[0m`;
          console.log(`  ${pos} ${sev.padEnd(16)} ${diag.message}  ${rule}`);
        }
      }
      const totalProblems = totalErrors + totalWarnings;
      if (totalProblems > 0) {
        const errStr = `${totalErrors} error${totalErrors === 1 ? "" : "s"}`;
        const warnStr = `${totalWarnings} warning${totalWarnings === 1 ? "" : "s"}`;
        console.log(`\n\x1b[31m✖ ${totalProblems} problem${totalProblems === 1 ? "" : "s"} (${errStr}, ${warnStr})\x1b[0m`);
      } else {
        console.log(`\x1b[32m✔ No lint issues found.\x1b[0m`);
      }
    }

    if (totalErrors > 0) process.exit(1);
    if (maxWarnings >= 0 && totalWarnings > maxWarnings) process.exit(1);
    process.exit(0);
  }

  let files = [];
  try {
    files = discoverFiles(paths, true);
  } catch (err) {
    console.error(`Discovery error: ${err.message}`);
    process.exit(2);
  }

  if (files.length === 0) {
    console.error("No .fcg or .fcc files found in the specified paths.");
    process.exit(0);
  }

  // Shared index so cross-file semantic rules resolve imports.
  const index = new WorkspaceIndex(createFsHost(paths[0]));
  const sources = new Map();
  for (const file of files) {
    try {
      const source = fs.readFileSync(file, "utf8");
      sources.set(file, source);
      index.setFile(file, source);
    } catch (err) {
      console.error(`Error reading ${file}: ${err.message}`);
      process.exit(2);
    }
  }

  let fixedFiles = 0;
  let fixedEdits = 0;
  if (fix) {
    for (const file of files) {
      let source = sources.get(file);
      let changed = false;
      for (let pass = 0; pass < 5; pass += 1) {
        const { lintResult } = lintSource(source, lintOptions, file, index);
        const applied = applySafeLintFixes(source, lintResult.diagnostics);
        if (applied.applied === 0 || applied.output === source) break;
        source = applied.output;
        changed = true;
        fixedEdits += applied.applied;
      }
      if (changed) {
        fs.writeFileSync(file, source, "utf8");
        sources.set(file, source);
        index.setFile(file, source);
        fixedFiles += 1;
      }
    }
    if (fixedFiles > 0) {
      console.error(`Applied ${fixedEdits} safe fix${fixedEdits === 1 ? "" : "es"} in ${fixedFiles} file${fixedFiles === 1 ? "" : "s"}.`);
    }
  }

  const results = [];
  let totalErrors = 0;
  let totalWarnings = 0;

  for (const file of files) {
    const { lintResult } = lintSource(sources.get(file), lintOptions, file, index);
    if (lintResult.diagnostics.length > 0) {
      results.push({
        filePath: file,
        diagnostics: lintResult.diagnostics,
        errorCount: lintResult.errorCount,
        warningCount: lintResult.warningCount,
      });
      totalErrors += lintResult.errorCount;
      totalWarnings += lintResult.warningCount;
    }
  }

  let suppressed = 0;
  if (baselineUpdatePath || baselinePath) {
    let entries;
    if (baselineUpdatePath) {
      entries = entriesFromResults(results);
      const outFile = resolve(baselineUpdatePath);
      fs.mkdirSync(dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, JSON.stringify(entries, null, 2) + "\n", "utf8");
      console.error(`Baseline written: ${entries.length} entr${entries.length === 1 ? "y" : "ies"} -> ${baselineUpdatePath}`);
    } else {
      try {
        entries = JSON.parse(fs.readFileSync(resolve(baselinePath), "utf8"));
      } catch (err) {
        console.error(`Cannot read baseline ${baselinePath}: ${err.message}`);
        process.exit(2);
      }
    }
    const applied = applyBaseline(results, entries);
    suppressed = applied.suppressed;
    results.length = 0;
    results.push(...applied.results);
    totalErrors = 0;
    totalWarnings = 0;
    for (const r of results) {
      totalErrors += r.errorCount;
      totalWarnings += r.warningCount;
    }
    if (suppressed > 0) {
      console.error(`Baseline suppressed ${suppressed} diagnostic(s).`);
    }
  }

  if (format === "json") {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const res of results) {
      console.log(`\n${res.filePath}`);
      for (const diag of res.diagnostics) {
        const pos = `${diag.line}:${diag.column}`.padEnd(8);
        const sev = diag.severity === "error" ? "\x1b[31merror\x1b[0m" : "\x1b[33mwarning\x1b[0m";
        const rule = `\x1b[90m${diag.ruleId}\x1b[0m`;
        console.log(`  ${pos} ${sev.padEnd(16)} ${diag.message}  ${rule}`);
      }
    }
    const totalProblems = totalErrors + totalWarnings;
    if (totalProblems > 0) {
      const errStr = `${totalErrors} error${totalErrors === 1 ? "" : "s"}`;
      const warnStr = `${totalWarnings} warning${totalWarnings === 1 ? "" : "s"}`;
      console.log(`\n\x1b[31m✖ ${totalProblems} problem${totalProblems === 1 ? "" : "s"} (${errStr}, ${warnStr})\x1b[0m`);
    } else {
      console.log(`\x1b[32m✔ No lint issues found across ${files.length} file${files.length === 1 ? "" : "s"}.\x1b[0m`);
    }
  }

  if (totalErrors > 0) process.exit(1);
  if (maxWarnings >= 0 && totalWarnings > maxWarnings) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
