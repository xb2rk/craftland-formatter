/**
 * @fileoverview no-self-compare (Tier B, warn): `x == x`, `a.b != a.b` —
 * an operand compared to itself is a copy-paste bug. Generic angle
 * brackets are excluded via TypeArguments spans from the AST.
 */

const COMPARISON_OPS = new Set(["==", "!=", "<", "<=", ">", ">="]);
const LEFT_BOUNDARIES = new Set([
  "&&", "||", ";", ",", "?", "=", ":=", "+=", "-=", "*=", "/=", "%=",
  "return", "var", "if", "while", "for", "{", "}",
]);
const RIGHT_BOUNDARIES = new Set([
  "&&", "||", ";", ",", "?", ":", "{", "}", "==", "!=", "<", "<=", ">", ">=",
]);

function extractLeftOperand(tokens, opIndex) {
  const result = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = opIndex - 1; i >= 0; i -= 1) {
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
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && LEFT_BOUNDARIES.has(token.text)) break;
    result.unshift(token);
  }
  return result.length > 0 ? result : null;
}

function extractRightOperand(tokens, opIndex) {
  const result = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = opIndex + 1; i < tokens.length; i += 1) {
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
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && RIGHT_BOUNDARIES.has(token.text)) break;
    result.push(token);
  }
  return result.length > 0 ? result : null;
}

function collectRangesOfKind(node, targetKind, ranges = []) {
  if (node.kind === targetKind) ranges.push({ start: node.start, end: node.end });
  for (const child of node.children ?? []) collectRangesOfKind(child, targetKind, ranges);
  return ranges;
}

/** @type {import("../engine.mjs").LintRule} */
export const noSelfCompare = {
  id: "no-self-compare",
  description: "Disallow comparisons where both sides are identical.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: null },

  create(context) {
    const typeArgumentRanges = collectRangesOfKind(context.tree, "TypeArguments");
    return {
      File() {
        const tokens = context.syntax;
        for (let i = 0; i < tokens.length; i += 1) {
          const opToken = tokens[i];
          if (!COMPARISON_OPS.has(opToken.text)) continue;
          if (opToken.text === "<" || opToken.text === ">") {
            const insideGeneric = typeArgumentRanges.some(
              (r) => opToken.start >= r.start && opToken.end <= r.end,
            );
            if (insideGeneric) continue;
            const prev = tokens[i - 1];
            if (opToken.text === "<" && prev && ["List", "Map", "Set"].includes(prev.text)) continue;
          }
          const left = extractLeftOperand(tokens, i);
          const right = extractRightOperand(tokens, i);
          if (!left || !right || left.length !== right.length) continue;
          let identical = true;
          for (let k = 0; k < left.length; k += 1) {
            if (left[k].text !== right[k].text) { identical = false; break; }
          }
          if (!identical) continue;
          const leftText = left.map((t) => t.text).join("");
          context.report({
            start: left[0].start,
            end: right.at(-1).end,
            line: opToken.line,
            column: opToken.column,
            message: opToken.text === "=="
              ? `Comparing '${leftText}' to itself is always true.`
              : `Comparing '${leftText}' to itself with '${opToken.text}' is always redundant or false.`,
          });
        }
      },
    };
  },
};
