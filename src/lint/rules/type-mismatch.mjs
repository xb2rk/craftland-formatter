/**
 * @fileoverview Checker rule: type-mismatch
 *
 * Flags literal assignments whose literal kind cannot match the
 * declared scalar type: `var x int = "hello"`, and assignments to a
 * uniquely-declared scalar variable in the same function. The compiler
 * rejects the declaration form (Error_AssignmentTypeNotMatch,
 * probe-verified 2026-12-12) → Tier A for the cases this lite checker
 * can prove. Non-literal values, generic types, member targets, and
 * variables declared more than once in a function are out of scope.
 */

import { literalCompatible, literalKindAt, syntaxTokens, tokensInRange } from "../scope.mjs";

/**
 * Extract (name, type) pairs from a Signature node's parameter list.
 * Handles `name Type` and `out var name Type` / `out name Type` forms.
 *
 * @param {readonly any[]} sigTokens tokens inside the Signature span
 * @returns {Array<{ name: string, type: string }>}
 */
function signatureParams(sigTokens) {
  const openIdx = sigTokens.findIndex((t) => t.text === "(");
  if (openIdx < 0) return [];
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < sigTokens.length; i++) {
    if (sigTokens[i].text === "(") depth++;
    else if (sigTokens[i].text === ")") {
      depth--;
      if (depth === 0) { closeIdx = i; break; }
    }
  }
  if (closeIdx < 0) return [];
  const inner = sigTokens.slice(openIdx + 1, closeIdx);
  const parts = [[]];
  let d = 0;
  for (const tok of inner) {
    if (tok.text === "<" || tok.text === "(" || tok.text === "[" || tok.text === "{") d++;
    else if (tok.text === ">" || tok.text === ")" || tok.text === "]" || tok.text === "}") d--;
    if (tok.text === "," && d === 0) parts.push([]);
    else parts.at(-1).push(tok);
  }
  const params = [];
  for (const part of parts) {
    const texts = part.map((t) => t.text);
    if (texts.length === 0) continue;
    let nameIdx = 0;
    if (texts[0] === "out") nameIdx = texts[1] === "var" ? 2 : 1;
    const name = texts[nameIdx];
    const type = texts[nameIdx + 1];
    if (name && type) params.push({ name, type });
  }
  return params;
}

/** @type {import("../../types/lint.js").LintRule} */
export const typeMismatch = {
  id: "type-mismatch",
  description: "Disallow literal assignments incompatible with the declared scalar type.",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

  create(context) {
    const tokens = syntaxTokens(context);
    return {
      Function(node) {
        const signature = (node.children ?? []).find((c) => c.kind === "Signature");
        const body = (node.children ?? []).find((c) => c.kind === "CodeBlock");
        if (!body) return;
        const bodyTokens = tokensInRange(tokens, body.start, body.end);
        /** @type {Map<string, string>} variable -> declared scalar type */
        const declared = new Map();
        /** @type {Set<string>} names declared more than once (ambiguous) */
        const ambiguous = new Set();
        const declare = (name, type) => {
          if (declared.has(name) && declared.get(name) !== type) ambiguous.add(name);
          else if (!ambiguous.has(name)) declared.set(name, type);
        };
        if (signature) {
          for (const p of signatureParams(tokensInRange(tokens, signature.start, signature.end))) {
            declare(p.name, p.type);
          }
        }

        const reportIfMismatch = (targetToken, type, valueIndex) => {
          const kind = literalKindAt(tokens, valueIndex);
          if (!kind) return;
          if (literalCompatible(type, kind)) return;
          const valueToken = tokens[valueIndex]?.text === "-" || tokens[valueIndex]?.text === "+"
            ? tokens[valueIndex + 1]
            : tokens[valueIndex];
          context.report({
            token: valueToken ?? targetToken,
            message: `Type mismatch: expected ${type}, actual ${kind}.`,
          });
        };

        for (let i = 0; i < bodyTokens.length; i++) {
          const tok = bodyTokens[i];
          const globalIdx = tokens.indexOf(tok);
          // var <name> <Type> = <literal>
          if (tok.text === "var" && tokens[globalIdx + 3]?.text === "=") {
            const name = tokens[globalIdx + 1]?.text;
            const type = tokens[globalIdx + 2]?.text;
            if (name && type) {
              declare(name, type);
              reportIfMismatch(tokens[globalIdx + 1], type, globalIdx + 4);
            }
            continue;
          }
          // <name> = <literal> at a statement boundary: previous syntax
          // token ends a statement/block or starts a line.
          if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "=") {
            const prev = bodyTokens[i - 1];
            const atBoundary = !prev || prev.text === ";" || prev.text === "{" || prev.text === "}" ||
              prev.line !== tok.line;
            if (!atBoundary) continue;
            const type = declared.get(tok.text);
            if (!type || ambiguous.has(tok.text)) continue;
            reportIfMismatch(tok, type, globalIdx + 2);
          }
        }
      },
    };
  },
};
