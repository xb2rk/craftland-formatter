/**
 * @fileoverview `.fclint.json` discovery and validation for lint severity
 * configuration.
 *
 * The formatter config (`.fcfmt.json`, handled by src/config.mjs) owns
 * layout options only. Lint severities live in a sibling file so the
 * formatter's strict unknown-key validation is never violated by lint
 * settings, and so CI and the editor share exactly one lint contract:
 *
 *   {
 *     "rules": {
 *       "no-unused-imports": "warn",
 *       "no-empty-block": "off"
 *     }
 *   }
 *
 * Rule IDs and severities are validated against the built-in registry;
 * typos fail fast instead of silently never applying.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { RULES_BY_ID } from "./rules/index.mjs";

const SEVERITIES = new Set(["off", "warn", "error"]);
const CONFIG_FILENAME = ".fclint.json";
const MAX_WALK_UP = 16;

/** Cache parsed configs by absolute path + mtime (editor refresh path is hot). */
const cache = new Map();

/**
 * Find the nearest `.fclint.json` at or above `startPath`
 * (a file path or directory path).
 *
 * @param {string} startPath
 * @returns {string | null} absolute config path, or null when none exists
 */
export function findLintConfigFile(startPath) {
  let current = path.resolve(startPath);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch {
    current = path.dirname(current);
  }
  for (let depth = 0; depth < MAX_WALK_UP; depth++) {
    const candidate = path.join(current, CONFIG_FILENAME);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * Load and validate the lint config applying to `startPath`.
 *
 * @param {string} startPath file or directory to start discovery from
 * @returns {{ rules: Record<string, string>, configPath: string | null }}
 * @throws {Error} on malformed JSON, unknown rule IDs, or bad severities
 */
export function loadLintConfig(startPath) {
  const configPath = findLintConfigFile(startPath);
  if (!configPath) return { rules: {}, configPath: null };
  return loadLintConfigFile(configPath);
}

/**
 * Load and validate one specific lint config file (explicit --config).
 *
 * @param {string} configPath
 * @returns {{ rules: Record<string, string>, configPath: string }}
 * @throws {Error} on missing/malformed file, unknown rules, bad severities
 */
export function loadLintConfigFile(configPath) {
  const absolute = path.resolve(configPath);
  const mtimeMs = fs.statSync(absolute).mtimeMs;
  const cached = cache.get(absolute);
  if (cached && cached.mtimeMs === mtimeMs) return cached.value;

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(absolute, "utf8"));
  } catch (err) {
    throw new Error(`Invalid lint config ${absolute}: ${err.message}`);
  }
  const rawRules = parsed.rules ?? {};
  if (typeof rawRules !== "object" || Array.isArray(rawRules)) {
    throw new Error(`Invalid lint config ${absolute}: "rules" must be an object`);
  }
  const rules = {};
  for (const [ruleId, severity] of Object.entries(rawRules)) {
    if (!RULES_BY_ID.has(ruleId)) {
      throw new Error(
        `Invalid lint config ${absolute}: unknown rule '${ruleId}'. ` +
        `Known rules: ${[...RULES_BY_ID.keys()].join(", ")}`,
      );
    }
    if (!SEVERITIES.has(severity)) {
      throw new Error(
        `Invalid lint config ${absolute}: rule '${ruleId}' severity must be off|warn|error, got '${severity}'`,
      );
    }
    rules[ruleId] = severity;
  }
  const value = { rules, configPath: absolute };
  cache.set(absolute, { mtimeMs, value });
  return value;
}

/**
 * Drop the parsed-config cache (tests, host reloads).
 */
export function clearLintConfigCache() {
  cache.clear();
}
