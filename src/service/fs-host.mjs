/**
 * @fileoverview Real-filesystem ResolveHost for the service layer.
 *
 * The only place outside the extension host that stats the disk:
 * existence checks, Assets-root discovery, editorGen/CorePath lookup
 * from the project layout, and Studio/extension library directories
 * (newest extension version first).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { findAssetsRoot } from "../resolve/imports.mjs";

/** @param {string} p @returns {boolean} */
function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** @param {string} p @returns {boolean} */
function exists(p) {
  return fs.existsSync(p);
}

/** Library/release dirs under Studio install + installed extensions, newest first. */
function collectStdlibDirs() {
  const dirs = [];
  const localAppData = process.env.LOCALAPPDATA || "";
  if (localAppData) {
    dirs.push(path.join(
      localAppData, "Programs", "Craftland Studio", "resources",
      "LocalData", "Utilities", "UGCLanguage", "release",
    ));
  }

  const home = process.env.USERPROFILE || process.env.HOME || "";
  const prefix = "craftlandstudio.ffugclanguage-";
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
        if (entry.isDirectory() && entry.name.startsWith(prefix)) {
          extensionDirs.push(path.join(root, entry.name));
        }
      }
    }
  }
  const byVersionDesc = (a, b) => {
    const pa = path.basename(a).slice(prefix.length).split(".").map(Number);
    const pb = path.basename(b).slice(prefix.length).split(".").map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      const diff = (pb[i] || 0) - (pa[i] || 0);
      if (diff) return diff;
    }
    return 0;
  };
  extensionDirs.sort(byVersionDesc);
  for (const dir of extensionDirs) {
    dirs.push(path.join(dir, "library", "release"));
  }
  return dirs.filter((dir) => exists(dir));
}

/** Read fcconfig CorePath (Temp/UGCLanguage first, then project root). */
function readCorePath(projectRoot) {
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

/**
 * Build a filesystem-backed resolve host for a workspace anchor path.
 * @param {string} anchorPath Any file or directory inside the workspace.
 * @returns {import("../resolve/imports.mjs").ResolveHost}
 */
export function createFsHost(anchorPath) {
  const assetsRoot = anchorPath ? findAssetsRoot(anchorPath, isDirectory) : null;
  const projectRoot = assetsRoot ? path.dirname(assetsRoot) : null;
  return {
    exists,
    isDirectory,
    assetsRoot,
    editorGenDir: projectRoot ? path.join(projectRoot, "Temp", "UGCLanguage", "editorGen") : null,
    corePath: projectRoot ? readCorePath(projectRoot) : null,
    stdlibDirs: collectStdlibDirs(),
  };
}
