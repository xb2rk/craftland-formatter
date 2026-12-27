/**
 * @fileoverview Workspace file discovery for the service layer:
 * collecting FC sources under a directory to feed the index/graphify.
 *
 * Respects `.fcfmtignore` (formatter contract) and, best-effort,
 * `.gitignore` at the walk root to avoid scanning generated/vendor trees.
 * Dotdirs and node_modules are always skipped.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { matchesGlob } from "./config.mjs";

const IGNORE_FILE_NAMES = [".fcfmtignore", ".gitignore"];

function readIgnoreRules(rootDir) {
  /** @type {{ pattern: string, base: string }[]} */
  const rules = [];
  for (const name of IGNORE_FILE_NAMES) {
    const file = path.join(rootDir, name);
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split(/\r\n|\r|\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      // Keep semantics simple/best-effort; skip patterns our glob cannot model.
      const plain = line.startsWith("!") ? line.slice(1) : line;
      if (!plain || plain.includes("..")) continue;
      rules.push({ pattern: line, base: rootDir });
    }
  }
  return rules;
}

function isIgnoredByRules(filePath, rules) {
  let ignored = false;
  for (const rule of rules) {
    const negative = rule.pattern.startsWith("!");
    const pattern = negative ? rule.pattern.slice(1) : rule.pattern;
    try {
      if (matchesGlob(filePath, rule.base, pattern)) ignored = !negative;
    } catch {
      // Best-effort: unsupported glob syntax is skipped.
    }
  }
  return ignored;
}

/**
 * Collect all .fcc/.fcg files under a directory (or a single file).
 * @param {string} dir
 * @param {{ respectIgnore?: boolean }} [options]
 * @returns {string[]} Sorted absolute paths.
 */
export function collectSourceFiles(dir, options = {}) {
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    return [];
  }
  if (stat.isFile()) {
    return /\.(fcg|fcc)$/i.test(dir) ? [path.resolve(dir)] : [];
  }

  const respectIgnore = options.respectIgnore !== false;
  const rules = respectIgnore ? readIgnoreRules(dir) : [];
  const results = [];

  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      if (respectIgnore && rules.length > 0 && isIgnoredByRules(full, rules)) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(fcg|fcc)$/i.test(entry.name)) {
        results.push(path.resolve(full));
      }
    }
  };

  walk(dir);
  return results.sort();
}

/**
 * Read every FC file under a root into {path, source} records.
 * @param {string} rootDir
 * @returns {{ path: string, source: string }[]}
 */
export function readWorkspaceFiles(rootDir) {
  return collectSourceFiles(rootDir).map((filePath) => ({
    path: filePath,
    source: fs.readFileSync(filePath, "utf8"),
  }));
}
