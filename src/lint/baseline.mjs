/**
 * @fileoverview Baseline suppression for lint diagnostics.
 *
 * A baseline file records pre-existing diagnostics (exact file + ruleId +
 * message) so CI can gate on NEW violations without a flag-day cleanup of
 * the whole tree — the same pattern as project-check's localization
 * baseline. Matching is deliberately exact (no line numbers): fixing a
 * baselined violation removes its entry on the next --baseline-update,
 * and editing the message re-surfaces the diagnostic for review.
 *
 * Paths are stored relative to the process working directory with forward
 * slashes, so baselines are portable inside one repository checkout.
 * Always run fclint from the repository root when using a baseline.
 */

import * as path from "node:path";

/**
 * Normalize a file path for baseline storage/matching: absolute, then
 * relative to `cwd` when inside it, with `/` separators.
 *
 * @param {string} filePath
 * @param {string} [cwd]
 * @returns {string}
 */
export function baselineFileKey(filePath, cwd = process.cwd()) {
  const absolute = path.resolve(cwd, filePath);
  const relative = path.relative(path.resolve(cwd), absolute);
  const chosen = relative && !relative.startsWith("..") ? relative : absolute;
  return chosen.split(path.sep).join("/");
}

/**
 * @param {string} filePath file the diagnostic came from (absolute or relative)
 * @param {string} ruleId
 * @param {string} message
 * @param {string} [cwd]
 * @returns {string} composite match key
 */
export function baselineKey(filePath, ruleId, message, cwd = process.cwd()) {
  return `${baselineFileKey(filePath, cwd)}\0${ruleId}\0${message}`;
}

/**
 * Build sorted, de-duplicated baseline entries from CLI-shaped results
 * (`[{ filePath, diagnostics: [{ ruleId, message }] }]`).
 *
 * @param {ReadonlyArray<{ filePath: string, diagnostics: readonly { ruleId: string, message: string }[] }>} results
 * @param {string} [cwd]
 * @returns {Array<{ file: string, ruleId: string, message: string }>}
 */
export function entriesFromResults(results, cwd = process.cwd()) {
  const seen = new Map();
  for (const result of results) {
    for (const diag of result.diagnostics) {
      const entry = {
        file: baselineFileKey(result.filePath, cwd),
        ruleId: diag.ruleId,
        message: diag.message,
      };
      seen.set(baselineKey(entry.file, entry.ruleId, entry.message, cwd), entry);
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.ruleId.localeCompare(b.ruleId) || a.message.localeCompare(b.message),
  );
}

/**
 * Remove baselined diagnostics from CLI-shaped results, recomputing the
 * per-file error/warning counts and dropping now-empty files.
 *
 * @param {Array<{ filePath: string, diagnostics: any[], errorCount: number, warningCount: number }>} results
 * @param {ReadonlyArray<{ file: string, ruleId: string, message: string }>} entries
 * @param {string} [cwd]
 * @returns {{ results: typeof results, suppressed: number }}
 */
export function applyBaseline(results, entries, cwd = process.cwd()) {
  const keys = new Set(entries.map((e) => baselineKey(e.file, e.ruleId, e.message, cwd)));
  let suppressed = 0;
  const kept = [];
  for (const result of results) {
    const diagnostics = result.diagnostics.filter((diag) => {
      if (keys.has(baselineKey(result.filePath, diag.ruleId, diag.message, cwd))) {
        suppressed++;
        return false;
      }
      return true;
    });
    if (diagnostics.length === 0 || diagnostics.length === result.diagnostics.length) {
      kept.push({ ...result, diagnostics });
    } else {
      kept.push({
        ...result,
        diagnostics,
        errorCount: diagnostics.filter((d) => d.severity === "error").length,
        warningCount: diagnostics.filter((d) => d.severity === "warn").length,
      });
    }
  }
  return { results: kept.filter((r) => r.diagnostics.length > 0), suppressed };
}
