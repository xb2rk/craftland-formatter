/**
 * @fileoverview `.fclint.json` discovery and validation (service IO).
 * Severities live in a sibling config so formatter strict validation is
 * never polluted; typos fail fast instead of silently never applying.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { RULES_BY_ID } from "../lint/rules/index.mjs";

const SEVERITIES = new Set(["off", "warn", "error"]);
const CONFIG_FILENAME = ".fclint.json";
const MAX_WALK_UP = 16;
const cache = new Map();

/** @param {string} startPath @returns {string | null} */
export function findLintConfigFile(startPath) {
  let current = path.resolve(startPath);
  try {
    if (fs.existsSync(current) && fs.statSync(current).isFile()) {
      current = path.dirname(current);
    }
  } catch {
    current = path.dirname(current);
  }
  for (let depth = 0; depth < MAX_WALK_UP; depth += 1) {
    const candidate = path.join(current, CONFIG_FILENAME);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * @param {string} startPath
 * @returns {{ rules: Record<string, string>, configPath: string | null }}
 */
export function loadLintConfig(startPath) {
  const configPath = findLintConfigFile(startPath);
  if (!configPath) return { rules: {}, configPath: null };
  return loadLintConfigFile(configPath);
}

/**
 * @param {string} configPath
 * @returns {{ rules: Record<string, string>, configPath: string }}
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

/** Drop the parsed-config cache (tests, host reloads). */
export function clearLintConfigCache() {
  cache.clear();
}
