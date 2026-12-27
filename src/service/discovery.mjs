/**
 * @fileoverview Shared filesystem discovery for Craftland project/stdlib roots.
 *
 * Used by both the CLI fs-host and the VSCode extension host. Centralises
 * the path/env conventions (Craftland Studio install, ffugclanguage
 * extension layout, fcconfig CorePath, editorGen) so they do not drift.
 */

import * as fs from "node:fs";
import * as path from "node:path";

const FFUGC_EXTENSION_PREFIX = "craftlandstudio.ffugclanguage-";
const STUDIO_RELEASE_REL = ["Programs", "Craftland Studio", "resources", "LocalData", "Utilities", "UGCLanguage", "release"];

/** @param {string} p @returns {boolean} */
export function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** @param {string} p @returns {boolean} */
export function exists(p) {
  return fs.existsSync(p);
}

/** @param {string} dirName @returns {number[]} */
function parseVersion(dirName) {
  return dirName.slice(FFUGC_EXTENSION_PREFIX.length).split(".").map((part) => Number(part) || 0);
}

/** Newest ffugclanguage extension version first. */
export function compareExtensionVersionsDesc(a, b) {
  const pa = parseVersion(path.basename(a));
  const pb = parseVersion(path.basename(b));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * Library/release dirs under Studio install + installed ffugclanguage
 * extensions (newest version first). Only existing directories are returned.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string }} [options]
 * @returns {string[]}
 */
export function collectStdlibDirs(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? env.USERPROFILE ?? env.HOME ?? "";
  const dirs = [];
  const localAppData = env.LOCALAPPDATA || "";
  if (localAppData) {
    dirs.push(path.join(localAppData, ...STUDIO_RELEASE_REL));
  }

  const extensionDirs = [];
  if (home) {
    for (const editor of [".vscode", ".vscode-insiders"]) {
      const root = path.join(home, editor, "extensions");
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith(FFUGC_EXTENSION_PREFIX)) {
          extensionDirs.push(path.join(root, entry.name));
        }
      }
    }
  }
  extensionDirs.sort(compareExtensionVersionsDesc);
  for (const dir of extensionDirs) {
    dirs.push(path.join(dir, "library", "release"));
  }
  return dirs.filter((dir) => isDirectory(dir));
}

/**
 * Read fcconfig CorePath (Temp/UGCLanguage first, then project root).
 * @param {string} projectRoot
 * @returns {string | null}
 */
export function readCorePath(projectRoot) {
  for (const candidate of [
    path.join(projectRoot, "Temp", "UGCLanguage", "fcconfig.json"),
    path.join(projectRoot, "fcconfig.json"),
  ]) {
    try {
      const config = JSON.parse(fs.readFileSync(candidate, "utf8").replace(/^\uFEFF/, ""));
      if (typeof config.CorePath === "string" && config.CorePath) return config.CorePath;
    } catch {
      // Missing/malformed fcconfig is not an error — resolution falls through.
    }
  }
  return null;
}

/** @param {string} projectRoot @returns {string} */
export function editorGenDirForProject(projectRoot) {
  return path.join(projectRoot, "Temp", "UGCLanguage", "editorGen");
}
