/**
 * @fileoverview On-disk persistence for the workspace index snapshot.
 *
 * Writes JSON atomically (temp file + rename in the same directory).
 * A missing/corrupt/stale-version cache file loads as null and the
 * caller rebuilds — cache failure is never a user-facing error.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  isValidSnapshot,
  restoreIndex,
  serializeIndex,
} from "../symbols/persist.mjs";

/**
 * @param {string} cacheFilePath Absolute path of the snapshot JSON file.
 */
export function createIndexStore(cacheFilePath) {
  return {
    /** @returns {object | null} Parsed snapshot or null when unusable. */
    load() {
      try {
        const data = JSON.parse(fs.readFileSync(cacheFilePath, "utf8").replace(/^\uFEFF/, ""));
        return isValidSnapshot(data) ? data : null;
      } catch {
        return null;
      }
    },

    /**
     * Persist the index snapshot atomically.
     * @param {import("../symbols/index.mjs").WorkspaceIndex} index
     */
    save(index) {
      const data = JSON.stringify(serializeIndex(index));
      fs.mkdirSync(path.dirname(cacheFilePath), { recursive: true });
      const tmp = cacheFilePath + ".tmp-" + process.pid;
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, cacheFilePath);
    },

    /**
     * Restore entries whose hash still matches; caller feeds new/changed
     * files afterwards via index.setFile.
     * @param {import("../resolve/imports.mjs").ResolveHost} host
     * @param {(path: string) => string | null} getSource
     * @returns {{ index: object, reused: string[], rebuilt: string[], dropped: string[] } | null}
     */
    restore(host, getSource) {
      const data = this.load();
      if (!data) return null;
      return restoreIndex(data, host, getSource);
    },
  };
}
