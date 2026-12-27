/**
 * @fileoverview Lexical pragma markers (`fc-format-ignore`) as protected
 * verbatim ranges, rewritten for the v2 AST.
 *
 * Contract (unchanged from v1 behaviour): `// fc-format-ignore` protects
 * the following entry; `/* fc-format-ignore-start *\/` …
 * `/* fc-format-ignore-end *\/` protects a block span. Ranges are widened
 * to whole entries, merged, and anchored to line starts so leading
 * indentation survives byte-for-byte. Unmatched markers are diagnostics
 * and abort formatting — silently reformatting a protected region would
 * be worse than failing.
 */

import { LF } from "../core/chars.mjs";
import { COMMENT_KINDS } from "./parts.mjs";

/**
 * @typedef {{
 *   phase: "pragma", code: "unmatched-ignore-marker", message: string,
 *   start: number, end: number, line: number, column: number
 * }} PragmaDiagnostic
 * @typedef {{ start: number, end: number, absolute?: boolean }} ProtectedRange
 */

const ENTRY_KINDS = new Set([
  "Import", "Graph", "TypeDefine", "AliasDefine", "FuncPointDefine", "Enum",
  "Tuple", "Component", "Function", "EventListener", "Field", "Property",
  "ReturnStatement", "BreakStatement", "ContinueStatement",
  "ExpressionStatement", "LocalVariable", "Assignment", "SelfAssignment",
  "FunctionPointAssignment", "IfStatement", "ForStatement", "WhileStatement",
  "SwitchStatement",
]);

/** @param {string} source @param {number} offset */
function lineStartOf(source, offset) {
  return source.lastIndexOf(LF, Math.max(0, offset - 1)) + 1;
}

/** @param {string} source @param {number} offset */
function anchoredStart(source, offset) {
  const start = lineStartOf(source, offset);
  return /^[ \t]*$/.test(source.slice(start, offset)) ? start : offset;
}

/**
 * @param {string} source
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {import("../syntax/ast.mjs").SyntaxNode} tree
 * @returns {{ ranges: ProtectedRange[], diagnostics: PragmaDiagnostic[] }}
 */
export function collectPragmas(source, tokens, tree) {
  const nodes = [];
  const pending = [tree];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node.kind !== "File") nodes.push(node);
    pending.push(...node.children);
  }

  const syntaxTokens = tokens.filter((token) => token.channel === "syntax");
  const rawRanges = [];
  const blockStack = [];
  const diagnostics = [];

  const report = (token, message) => {
    diagnostics.push({
      phase: "pragma",
      code: "unmatched-ignore-marker",
      message,
      start: token.start,
      end: token.end,
      line: token.line,
      column: token.column,
    });
  };

  for (const token of tokens) {
    if (!COMMENT_KINDS.has(token.kind)) continue;
    const marker = token.text.trim();

    if (/^\/\*\s*fc-format-ignore-start\s*\*\/$/.test(marker)) {
      blockStack.push(token);
      continue;
    }
    if (/^\/\*\s*fc-format-ignore-end\s*\*\/$/.test(marker)) {
      if (blockStack.length === 0) {
        report(token, "Ignore end marker has no matching start marker.");
      } else {
        const startToken = blockStack.pop();
        if (blockStack.length === 0) {
          rawRanges.push({ start: anchoredStart(source, startToken.start), end: token.end });
        }
      }
      continue;
    }
    if (/^\/\/\s*fc-format-ignore$/.test(marker) && blockStack.length === 0) {
      const next = syntaxTokens.find((candidate) => candidate.start >= token.end);
      if (!next) continue;
      const matching = nodes
        .filter((node) => ENTRY_KINDS.has(node.kind) && node.start === next.start)
        .sort((a, b) => b.end - a.end);
      const enclosing = nodes
        .filter((node) => ENTRY_KINDS.has(node.kind) && node.start <= next.start && node.end > next.start)
        .sort((a, b) => (a.end - a.start) - (b.end - b.start));
      const target = matching[0] ?? enclosing[0];
      if (!target) continue;

      let entryEnd = target.end;
      const trailing = tokens.filter((candidate) =>
        COMMENT_KINDS.has(candidate.kind) && candidate.start >= entryEnd);
      for (const comment of trailing) {
        if (!/^[ \t]*$/.test(source.slice(entryEnd, comment.start))) break;
        entryEnd = comment.end;
      }
      rawRanges.push({
        start: Math.min(anchoredStart(source, token.start), target.start),
        end: entryEnd,
      });
    }
  }

  for (const token of blockStack) {
    report(token, "Ignore start marker has no matching end marker.");
  }

  // Widen ranges that cut across entry boundaries to whole entries.
  const entries = nodes.filter((node) => ENTRY_KINDS.has(node.kind));
  for (const range of rawRanges) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of entries) {
        if (node.start < range.start && node.end > range.start && node.end < range.end) {
          range.start = anchoredStart(source, node.start);
          changed = true;
        }
        if (node.start > range.start && node.start < range.end && node.end > range.end) {
          range.end = node.end;
          changed = true;
        }
      }
    }
  }

  rawRanges.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of rawRanges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range, absolute: range.start === lineStartOf(source, range.start) });
    }
  }

  return { ranges: merged, diagnostics };
}
