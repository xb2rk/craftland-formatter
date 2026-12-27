/**
 * @fileoverview no-self-assignment (Tier B, warn): `x = x`, `o.p = o.p`.
 * Token-scan over the file, excluding signature/enum/collection spans
 * where `=` has a different meaning (defaults, members, fields).
 */

const STATEMENT_LEFT_BOUNDARIES = new Set([";", "{", "}", "var", "return", "if", "while", "for"]);
const STATEMENT_RIGHT_BOUNDARIES = new Set([";", ",", "{", "}"]);
const EXCLUDED_KINDS = new Set(["Signature", "Enum", "DeclarationBlock", "Collection"]);

function extractAssignLeft(tokens, assignIndex) {
  const result = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = assignIndex - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    if (token.text === ")") { parenDepth += 1; result.unshift(token); continue; }
    if (token.text === "]") { bracketDepth += 1; result.unshift(token); continue; }
    if (token.text === "}") { braceDepth += 1; result.unshift(token); continue; }
    if (token.text === "(") {
      if (parenDepth > 0) { parenDepth -= 1; result.unshift(token); continue; }
      break;
    }
    if (token.text === "[") {
      if (bracketDepth > 0) { bracketDepth -= 1; result.unshift(token); continue; }
      break;
    }
    if (token.text === "{") {
      if (braceDepth > 0) { braceDepth -= 1; result.unshift(token); continue; }
      break;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if (STATEMENT_LEFT_BOUNDARIES.has(token.text)) break;
      if (token.line < tokens[assignIndex].line) break;
    }
    result.unshift(token);
  }
  if (result.length === 0) return null;
  const isLValue = result.every(
    (t) => t.kind === "IDENTIFIER" || t.text === "." || t.text === "[" || t.text === "]" || t.kind.endsWith("_LIT"),
  );
  return isLValue ? result : null;
}

function extractAssignRight(tokens, assignIndex) {
  const result = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = assignIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.text === "(") { parenDepth += 1; result.push(token); continue; }
    if (token.text === "[") { bracketDepth += 1; result.push(token); continue; }
    if (token.text === "{") { braceDepth += 1; result.push(token); continue; }
    if (token.text === ")") {
      if (parenDepth > 0) { parenDepth -= 1; result.push(token); continue; }
      break;
    }
    if (token.text === "]") {
      if (bracketDepth > 0) { bracketDepth -= 1; result.push(token); continue; }
      break;
    }
    if (token.text === "}") {
      if (braceDepth > 0) { braceDepth -= 1; result.push(token); continue; }
      break;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if (STATEMENT_RIGHT_BOUNDARIES.has(token.text)) break;
      const prev = result.at(-1);
      if (prev && token.line > prev.line) break;
    }
    result.push(token);
  }
  return result.length > 0 ? result : null;
}

function collectExcludedRanges(node, ranges = []) {
  if (EXCLUDED_KINDS.has(node.kind)) ranges.push({ start: node.start, end: node.end });
  for (const child of node.children ?? []) collectExcludedRanges(child, ranges);
  return ranges;
}

/** @type {import("../engine.mjs").LintRule} */
export const noSelfAssignment = {
  id: "no-self-assignment",
  description: "Disallow assignments where both sides are identical.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: null },

  create(context) {
    let excludedRanges = [];
    return {
      File(node) {
        excludedRanges = collectExcludedRanges(node);
      },
      "File:exit"() {
        const tokens = context.syntax;
        for (let i = 0; i < tokens.length; i += 1) {
          const token = tokens[i];
          if (token.text !== "=") continue;
          const prev = tokens[i - 1];
          const next = tokens[i + 1];
          if (prev && [":", "+", "-", "*", "/", "%", "!", "<", ">", "="].includes(prev.text)) continue;
          if (next?.text === "=") continue;
          if (excludedRanges.some((r) => token.start >= r.start && token.end <= r.end)) continue;
          const left = extractAssignLeft(tokens, i);
          const right = extractAssignRight(tokens, i);
          if (!left || !right || left.length !== right.length) continue;
          let identical = true;
          for (let k = 0; k < left.length; k += 1) {
            if (left[k].text !== right[k].text) { identical = false; break; }
          }
          if (!identical) continue;
          context.report({
            start: left[0].start,
            end: right.at(-1).end,
            line: token.line,
            column: token.column,
            message: `Assigning '${left.map((t) => t.text).join("")}' to itself is redundant.`,
          });
        }
      },
    };
  },
};
