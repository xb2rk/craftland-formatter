/**
 * @fileoverview Checker rule: call-arity
 *
 * Flags calls whose argument count disagrees with the resolved
 * signature (qualified `Alias.Func(...)` via imported files, bare calls
 * to functions declared in this file or imported unqualified). The
 * compiler rejects these (Error_ArgsCountMissMatch, probe-verified
 * 2026-12-12).
 *
 * Tier B (warn) for now: signature strings come from the IDE extractor,
 * so exotic parameter forms (defaults, out-params, function types)
 * can miscount. Only confident parses (balanced top-level commas, no
 * "...") are compared. Promotion to Tier A requires the differential
 * probe suite (scripts/probe-lint-vs-compiler.mjs) covering the forms
 * that appear in the host project.
 */

import { countSignatureParams, importedScope, ownFlatSymbols, syntaxTokens } from "../scope.mjs";

const NON_CALL_HEADS = new Set([
  "if", "while", "for", "return", "func", "event", "var", "switch",
]);

/**
 * Count arguments in a parenthesised token list starting at tokens[i] === "(".
 * @param {readonly any[]} tokens syntax tokens
 * @param {number} i index of "("
 * @returns {number} argument count, or -1 when unbalanced
 */
function countCallArgs(tokens, i) {
  let depth = 0;
  let angleDepth = 0;
  let commas = 0;
  let sawToken = false;
  for (let j = i; j < tokens.length; j++) {
    const text = tokens[j].text;
    const prev = tokens[j - 1];
    // Generic angle brackets are written adjacently (`Map<int, int>`):
    // only an adjacent '<' after an identifier opens a type argument
    // list, so comparison `a < b` (spaced) never inflates the count.
    if (text === "<" && prev && prev.end === tokens[j].start) angleDepth++;
    else if (text === ">" && angleDepth > 0 && prev && prev.end === tokens[j].start) angleDepth--;
    if (text === "(" || text === "[" || text === "{") depth++;
    else if (text === ")" || text === "]" || text === "}") {
      depth--;
      if (depth === 0) {
        if (!sawToken) return 0;
        // Trailing comma (`f(a, b,)`) is legal FC: it does not start
        // another argument.
        return prev && prev.text === "," ? commas : commas + 1;
      }
      if (depth < 0) return -1;
    } else if (text === "," && depth === 1 && angleDepth === 0) {
      commas++;
    }
    if (j > i && depth >= 1) sawToken = true;
  }
  return -1;
}

/** @type {import("../../types/lint.js").LintRule} */
export const callArity = {
  id: "call-arity",
  description: "Disallow calls whose argument count does not match the resolved signature.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible" },

  create(context) {
    return {
      File() {
        if (!context.filePath) return;
        const tokens = syntaxTokens(context);
        const scope = importedScope(context);
        if (scope.unresolvedImports.length > 0) return;

        // Bare-name signatures: own declarations + unqualified imports.
        const bareSignatures = new Map();
        for (const [name, symbol] of ownFlatSymbols(context)) {
          if ((symbol.kind === "Function" || symbol.kind === "EventListener") && symbol.signature) {
            bareSignatures.set(name, symbol.signature.params);
          }
        }
        for (const [qualified, signature] of scope.signatures) {
          const bare = qualified.slice(qualified.indexOf(".") + 1);
          if (!bareSignatures.has(bare)) bareSignatures.set(bare, signature.params);
        }

        const checkCall = (nameToken, paramsString, openParenGlobalIdx) => {
          if (!paramsString || paramsString.includes("...")) return;
          const expected = countSignatureParams(paramsString);
          if (expected < 0) return;
          const actual = countCallArgs(tokens, openParenGlobalIdx);
          if (actual < 0 || actual === expected) return;
          context.report({
            token: nameToken,
            message: `Call to '${nameToken.text}' expects ${expected} argument(s), got ${actual}.`,
          });
        };

        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i];
          if (tok.kind !== "IDENTIFIER") continue;
          // Qualified call: Alias.Func(...)
          if (tokens[i + 1]?.text === "." && tokens[i + 2]?.kind === "IDENTIFIER" && tokens[i + 3]?.text === "(") {
            const signature = scope.signatures.get(`${tok.text}.${tokens[i + 2].text}`);
            if (signature) checkCall(tokens[i + 2], signature.params, i + 3);
            continue;
          }
          // Bare call: Func(...) not preceded by '.' and not a control head.
          if (tokens[i + 1]?.text !== "(") continue;
          if (i > 0 && tokens[i - 1].text === ".") continue;
          // Declaration headers (`func Name(...)`, `event Name(...)`) are
          // not calls — identified by the keyword immediately before.
          if (i > 0 && (tokens[i - 1].text === "func" || tokens[i - 1].text === "event")) continue;
          if (NON_CALL_HEADS.has(tok.text)) continue;
          const params = bareSignatures.get(tok.text);
          if (params !== undefined) checkCall(tok, params, i + 1);
        }
      },
    };
  },
};
