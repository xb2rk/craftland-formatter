/**
 * @fileoverview Checker rule: call-arity
 *
 * Flags calls whose argument count disagrees with the resolved
 * signature (qualified `Alias.Func(...)` via imported files, bare calls
 * to functions declared in this file or imported unqualified). The
 * compiler rejects these (Error_ArgsCountMissMatch, probe-verified
 * 2026-12-12).
 *
 * Tier A (error): promoted after the differential probe passed
 * (scripts/probe-lint-vs-compiler.mjs, wrong-arity case) AND a
 * whole-tree run on the host project produced zero findings —
 * signature strings from the extractor were validated against both.
 * Parameter defaults widen the accepted range to
 * required..total; only confident parses (balanced top-level commas,
 * no "...") are compared, everything else is skipped silently.
 */

import { importedScope, literalCompatible, literalKindAt, ownFlatSymbols, signatureParamRange, signatureParamType, splitTopLevelParamsString, syntaxTokens } from "../scope.mjs";

const NON_CALL_HEADS = new Set([
  "if", "while", "for", "return", "func", "event", "var", "switch",
]);

/**
 * Count arguments in a parenthesised token list starting at tokens[i] === "(".
 * @param {readonly any[]} tokens syntax tokens
 * @param {number} i index of "("
 * @returns {number} argument count, or -1 when unbalanced
 */
function scanCallArgs(tokens, i) {
  let depth = 0;
  let angleDepth = 0;
  let commas = 0;
  let sawToken = false;
  let expectingArg = false;
  const starts = [];
  for (let j = i; j < tokens.length; j++) {
    const text = tokens[j].text;
    const prev = tokens[j - 1];
    // Generic angle brackets are written adjacently (`Map<int, int>`):
    // only an adjacent '<' after an identifier opens a type argument
    // list, so comparison `a < b` (spaced) never inflates the count.
    if (text === "<" && prev && prev.end === tokens[j].start) angleDepth++;
    else if (text === ">" && angleDepth > 0 && prev && prev.end === tokens[j].start) angleDepth--;
    if (text === "(" || text === "[" || text === "{") {
      depth++;
      if (j === i) expectingArg = true;
    } else if (text === ")" || text === "]" || text === "}") {
      depth--;
      if (depth === 0) {
        if (!sawToken) return { count: 0, starts };
        // Trailing comma (`f(a, b,)`) is legal FC: it does not start
        // another argument, so starts.length already equals the count.
        return { count: starts.length, starts };
      }
      if (depth < 0) return { count: -1, starts };
    } else if (text === "," && depth === 1 && angleDepth === 0) {
      commas++;
      expectingArg = true;
    }
    if (j > i && depth >= 1) {
      if (expectingArg && text !== ",") {
        starts.push(j);
        expectingArg = false;
      }
      sawToken = true;
    }
  }
  return { count: -1, starts };
}

/** @type {import("../../types/lint.js").LintRule} */
export const callArity = {
  id: "call-arity",
  description: "Disallow calls whose argument count does not match the resolved signature.",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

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
          const range = signatureParamRange(paramsString);
          if (!range) return;
          const scanned = scanCallArgs(tokens, openParenGlobalIdx);
          const actual = scanned.count;
          if (actual < 0) return;
          if (actual < range.required || actual > range.total) {
            const expects = range.required === range.total
              ? `expects ${range.total} argument(s)`
              : `expects ${range.required}..${range.total} argument(s)`;
            context.report({
              token: nameToken,
              message: `Call to '${nameToken.text}' ${expects}, got ${actual}.`,
            });
            return;
          }
          // Literal argument vs declared parameter type (compiler
          // Error_AssignmentTypeNotMatch parity, probe-verified).
          // Only scalar/Number parameters are judged; `Number` is the
          // engine numeric pseudo-type accepting int and float.
          const parts = splitTopLevelParamsString(paramsString) ?? [];
          for (let pos = 0; pos < scanned.starts.length && pos < parts.length; pos++) {
            const paramType = signatureParamType(parts[pos]);
            if (!paramType) continue;
            const kind = literalKindAt(tokens, scanned.starts[pos]);
            if (!kind) continue;
            const ok = paramType === "Number"
              ? kind === "int" || kind === "float"
              : literalCompatible(paramType, kind);
            if (!ok) {
              const startTok = tokens[scanned.starts[pos]];
              const valueTok = startTok.text === "-" || startTok.text === "+" ? tokens[scanned.starts[pos] + 1] : startTok;
              context.report({
                token: valueTok ?? nameToken,
                message: `Argument ${pos + 1} to '${nameToken.text}' expects ${paramType}, actual ${kind}.`,
              });
            }
          }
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
