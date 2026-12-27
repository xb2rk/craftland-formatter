/**
 * @fileoverview Workspace file discovery for the service layer:
 * collecting FC sources under a directory to feed the index/graphify.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Collect all .fcc/.fcg files under a directory (or a single file).
 * @param {string} dir
 * @returns {string[]} Sorted absolute paths.
 */
export function collectSourceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const stat = fs.statSync(dir);
  if (stat.isFile()) {
    return /\.(fcg|fcc)$/i.test(dir) ? [path.resolve(dir)] : [];
  }

  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(fcg|fcc)$/i.test(entry.name)) {
      results.push(path.resolve(full));
    }
  }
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
