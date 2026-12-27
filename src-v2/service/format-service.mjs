/**
 * @fileoverview File-aware formatting service shared by CLI and editor:
 * resolve project config for a path, honor ignore rules, drive the
 * v2 format engine with the resolved leaves.
 */

import { extname } from "node:path";
import { ConfigError } from "../config/registry.mjs";
import { formatSource } from "../format/format.mjs";
import { resolveConfig } from "./config.mjs";

/**
 * @param {string} source
 * @param {string} filePath .fcg or .fcc path used for config + kind.
 * @param {{ resolvedConfig?: object, configPath?: string, cliLeaves?: object,
 *           editorSettings?: object, fallbackIndent?: object | null }} [settings]
 * @returns {{ output: string | null, diagnostics: object[], ignored: boolean, config: object }}
 */
export function formatConfiguredSource(source, filePath, settings = {}) {
  const config = settings.resolvedConfig ?? resolveConfig(filePath, settings);
  if (config.ignored) {
    return { output: null, diagnostics: [], ignored: true, config };
  }
  const kind = extname(filePath).slice(1).toLowerCase();
  if (kind !== "fcg" && kind !== "fcc") {
    throw new ConfigError(`${filePath}: expected a .fcg or .fcc file`);
  }
  const result = formatSource(source, kind, config.leaves);
  return { ...result, ignored: false, config };
}
