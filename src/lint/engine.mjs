/**
 * @fileoverview Lint engine over a v2 file unit.
 *
 * Rules register visitors by AST node kind (plus `:exit` variants);
 * the engine walks the tree once, stamps ruleId/severity onto every
 * report, and sorts diagnostics in reading order. Cross-file rules
 * resolve through the optional WorkspaceIndex — without one, every
 * import is unresolved and semantic rules stay silent (headless-safe,
 * same contract as v1).
 */

import { lexSource } from "../lex/lexer.mjs";
import { parseSource } from "../syntax/parser.mjs";
import { createFileUnit } from "../resolve/project.mjs";
import { syntaxTokensOf } from "./scope.mjs";
import { BUILTIN_RULES } from "./rules/index.mjs";

/**
 * @typedef {{
 *   ruleId: string, severity: "warn" | "error", message: string,
 *   start: number, end: number, line: number, column: number,
 *   fix?: object, source?: string
 * }} LintDiagnostic
 * @typedef {{
 *   filePath?: string, sourceText: string,
 *   unit: import("../resolve/project.mjs").FileUnit,
 *   tokens: readonly import("../lex/tokens.mjs").Token[],
 *   syntax: readonly import("../lex/tokens.mjs").Token[],
 *   tree: import("../syntax/ast.mjs").SyntaxNode,
 *   index: import("../symbols/index.mjs").WorkspaceIndex | null,
 *   report: (descriptor: object) => void
 * }} LintContext
 */

/**
 * Normalize the flexible lintDocument inputs:
 * - lintDocument(unit, options, index)
 * - lintDocument(parseResult, sourceText, options, filePath, index) [legacy facade]
 * @param {object} input
 * @param {unknown[]} rest
 * @returns {{ unit: object, options: object, filePath: string | undefined, index: object | null }}
 */
function normalizeInput(input, rest) {
  if (input && typeof input === "object" && "unit" in input === false && input.tree && input.tokens && typeof rest[0] === "string") {
    // Legacy shape: (parseResult, sourceText, options, filePath, index)
    const [sourceText, options = {}, filePath, index = null] = rest;
    return {
      unit: {
        path: filePath ?? "",
        source: sourceText,
        kind: filePath && filePath.endsWith(".fcc") ? "fcc" : "fcg",
        tokens: input.tokens,
        tree: input.tree,
        diagnostics: input.diagnostics ?? [],
        imports: input.unit?.imports ?? [],
      },
      options,
      filePath,
      index,
    };
  }
  if (input && typeof input === "object" && input.unit) {
    return { unit: input.unit, options: rest[0] ?? {}, filePath: input.unit.path, index: rest[1] ?? null };
  }
  // Direct FileUnit.
  const options = rest[0] ?? {};
  const index = rest[1] ?? options?.index ?? null;
  return { unit: input, options, filePath: input?.path, index };
}

/**
 * Lint one file unit.
 * @param {object} input FileUnit (or legacy parseResult, see normalizeInput)
 * @param {unknown[]} rest lintDocument overload args
 * @returns {{ diagnostics: LintDiagnostic[], warningCount: number, errorCount: number }}
 */
export function lintDocument(input, ...rest) {
  const { unit, options, filePath, index } = normalizeInput(input, rest);
  if (!unit?.tree) return { diagnostics: [], warningCount: 0, errorCount: 0 };

  const diagnostics = [];
  let currentRuleId = "";
  let currentSeverity = "warn";

  const ctx = {
    filePath,
    sourceText: unit.source,
    unit,
    tokens: unit.tokens,
    syntax: syntaxTokensOf(unit),
    tree: unit.tree,
    index,
    report(descriptor) {
      let start = descriptor.start;
      let end = descriptor.end;
      let line = descriptor.line;
      let column = descriptor.column;
      if (descriptor.token) {
        start = descriptor.token.start;
        end = descriptor.token.end;
        line = descriptor.token.line;
        column = descriptor.token.column;
      } else if (descriptor.node) {
        start = descriptor.node.start;
        end = descriptor.node.end;
        if (descriptor.node.line !== undefined && descriptor.node.column !== undefined) {
          line = descriptor.node.line;
          column = descriptor.node.column;
        }
      }
      if (start === undefined) start = 0;
      if (end === undefined) end = start;
      if (line === undefined || column === undefined) {
        const pos = positionAt(unit.source, start);
        line = pos.line;
        column = pos.column;
      }
      diagnostics.push({
        ruleId: currentRuleId,
        severity: currentSeverity,
        message: descriptor.message,
        start,
        end,
        line,
        column,
        fix: descriptor.fix,
      });
    },
  };

  const visitorsByKind = new Map();
  for (const rule of BUILTIN_RULES) {
    const configured = options.rules?.[rule.id];
    const severity = configured ?? rule.defaultSeverity;
    if (severity === "off") continue;
    const visitors = rule.create(ctx);
    for (const [kind, handler] of Object.entries(visitors)) {
      if (typeof handler !== "function") continue;
      let list = visitorsByKind.get(kind);
      if (!list) {
        list = [];
        visitorsByKind.set(kind, list);
      }
      list.push({ ruleId: rule.id, severity, handler });
    }
  }

  const walk = (node) => {
    const handlers = visitorsByKind.get(node.kind);
    if (handlers) {
      for (const entry of handlers) {
        currentRuleId = entry.ruleId;
        currentSeverity = entry.severity;
        entry.handler(node);
      }
    }
    for (const child of node.children ?? []) walk(child);
    const exits = visitorsByKind.get(node.kind + ":exit");
    if (exits) {
      for (const entry of exits) {
        currentRuleId = entry.ruleId;
        currentSeverity = entry.severity;
        entry.handler(node);
      }
    }
  };
  walk(unit.tree);

  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column || a.start - b.start);
  let warningCount = 0;
  let errorCount = 0;
  for (const d of diagnostics) {
    if (d.severity === "error") errorCount += 1;
    else if (d.severity === "warn") warningCount += 1;
  }
  return { diagnostics, warningCount, errorCount };
}

/** @param {string} source @param {number} offset @returns {{ line: number, column: number }} */
function positionAt(source, offset) {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < clamped; i += 1) {
    if (source[i] === "\n") {
      line += 1;
      lineStart = i + 1;
    } else if (source[i] === "\r") {
      if (source[i + 1] === "\n" && i + 1 < clamped) i += 1;
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: clamped - lineStart };
}

/**
 * Lex + strict-parse + lint in one step. Parse failures surface as error
 * diagnostics (source: "parse") so CI never reads broken syntax as clean.
 * @param {string} sourceText
 * @param {{ rules?: Record<string, string>, index?: object | null }} [options]
 * @param {string} [filePath]
 * @param {object | null} [index] WorkspaceIndex for cross-file rules.
 * @returns {{ parseResult: object, lintResult: object }}
 */
/**
 * Apply non-overlapping safe lint fixes to source text.
 * Returns the fixed text and the number of fixes applied.
 * @param {string} sourceText
 * @param {readonly LintDiagnostic[]} diagnostics
 * @returns {{ output: string, applied: number }}
 */
export function applySafeLintFixes(sourceText, diagnostics) {
  const fixes = [];
  for (const diag of diagnostics ?? []) {
    const fix = diag?.fix;
    if (!fix || fix.applicability !== "safe") continue;
    if (typeof fix.start !== "number" || typeof fix.end !== "number") continue;
    if (fix.start < 0 || fix.end < fix.start || fix.end > sourceText.length) continue;
    fixes.push({ start: fix.start, end: fix.end, text: String(fix.text ?? "") });
  }
  // Sort descending; skip overlaps to avoid corrupting offsets.
  fixes.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = sourceText;
  let applied = 0;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const fix of fixes) {
    if (fix.end > lastStart) continue; // overlaps a previously applied fix
    output = output.slice(0, fix.start) + fix.text + output.slice(fix.end);
    lastStart = fix.start;
    applied += 1;
  }
  return { output, applied };
}

export function lintSource(sourceText, options = {}, filePath = undefined, index = null) {
  const kind = filePath && filePath.endsWith(".fcc") ? "fcc" : "fcg";
  const lexed = lexSource(sourceText);
  const strict = parseSource(sourceText, kind, { lexed });
  const unitPath = filePath ?? "";
  const unit = createFileUnit(unitPath, sourceText);
  const parseResult = {
    tree: strict.tree,
    diagnostics: strict.diagnostics,
    tokens: lexed.tokens,
    unit,
  };

  const parseDiagnostics = (strict.diagnostics ?? []).map((d) => ({
    ruleId: d.code ?? "parse-error",
    severity: "error",
    message: d.message,
    start: d.start ?? 0,
    end: d.end ?? d.start ?? 0,
    line: d.line ?? 1,
    column: d.column ?? 0,
    source: "parse",
  }));

  if (!strict.tree) {
    return {
      parseResult,
      lintResult: { diagnostics: parseDiagnostics, errorCount: parseDiagnostics.length, warningCount: 0 },
    };
  }

  const lintResult = lintDocument(unit, options, index ?? options?.index ?? null);
  if (parseDiagnostics.length === 0) return { parseResult, lintResult };
  const diagnostics = [...parseDiagnostics, ...lintResult.diagnostics].sort(
    (a, b) => a.line - b.line || a.column - b.column || a.start - b.start,
  );
  return {
    parseResult,
    lintResult: {
      diagnostics,
      errorCount: lintResult.errorCount + parseDiagnostics.length,
      warningCount: lintResult.warningCount,
    },
  };
}
