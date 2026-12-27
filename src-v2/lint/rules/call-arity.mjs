/**
 * @fileoverview call-arity (Tier A, error): argument counts must match the
 * resolved signature, defaults widening the accepted range
 * (Error_ArgsCountMissMatch). Also rejects generic-call syntax
 * `Name<Type>(...)` (Error_CallFuncByInvalidFuncExp). Only confident
 * parses are judged; everything else is skipped silently.
 */

import {
  importedScope,
  ownFlatSymbols,
  signatureParamRange,
} from "../scope.mjs";

const NON_CALL_HEADS = new Set(["if", "while", "for", "return", "func", "event", "var", "switch"]);

/**
 * Count arguments in the parenthesised list at tokens[i] === "(".
 * @returns {{ count: number, starts: number[] }} count -1 when unbalanced.
 */
function scanCallArgs(tokens, i) {
  let depth = 0;
  let angleDepth = 0;
  let sawToken = false;
  let expectingArg = false;
  const starts = [];
  for (let j = i; j < tokens.length; j += 1) {
    const text = tokens[j].text;
    const prev = tokens[j - 1];
    if (text === "<" && prev && prev.end === tokens[j].start) angleDepth += 1;
    else if (text === ">" && angleDepth > 0 && prev && prev.end === tokens[j].start) angleDepth -= 1;
    if (text === "(" || text === "[" || text === "{") {
      depth += 1;
      if (j === i) expectingArg = true;
    } else if (text === ")" || text === "]" || text === "}") {
      depth -= 1;
      if (depth === 0) {
        if (!sawToken) return { count: 0, starts };
        return { count: starts.length, starts };
      }
      if (depth < 0) return { count: -1, starts };
    } else if (text === "," && depth === 1 && angleDepth === 0) {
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

/** @type {import("../engine.mjs").LintRule} */
export const callArity = {
  id: "call-arity",
  description: "Disallow calls whose argument count does not match the resolved signature.",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible", stockCode: "Error_ArgsCountMissMatch" },

  create(context) {
    return {
      File() {
        if (!context.filePath) return;
        const tokens = context.syntax;
        const scope = importedScope(context);
        if (scope.unresolvedImports.length > 0) return;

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

        const checkCall = (nameToken, paramsString, openParenIdx) => {
          if (!paramsString || paramsString.includes("...")) return;
          const range = signatureParamRange(paramsString);
          if (!range) return;
          const actual = scanCallArgs(tokens, openParenIdx).count;
          if (actual < 0) return;
          if (actual < range.required || actual > range.total) {
            const expects = range.required === range.total
              ? `expects ${range.total} argument(s)`
              : `expects ${range.required}..${range.total} argument(s)`;
            context.report({
              token: nameToken,
              message: `Call to '${nameToken.text}' ${expects}, got ${actual}.`,
            });
          }
        };

        for (let i = 0; i < tokens.length; i += 1) {
          const tok = tokens[i];
          if (tok.kind !== "IDENTIFIER") continue;

          if (tokens[i + 1]?.text === "<" && tok.end === tokens[i + 1].start) {
            let angle = 0;
            let closeAngle = -1;
            for (let j = i + 1; j < tokens.length; j += 1) {
              const t = tokens[j].text;
              if (t === "<") angle += 1;
              else if (t === ">") {
                angle -= 1;
                if (angle === 0) { closeAngle = j; break; }
              }
            }
            if (closeAngle > 0 && tokens[closeAngle + 1]?.text === "(") {
              context.report({
                token: tok,
                message: `Generic call syntax '${tok.text}<...>(...)' is rejected by the compiler (Error_CallFuncByInvalidFuncExp).`,
              });
              continue;
            }
          }

          if (tokens[i + 1]?.text === "." && tokens[i + 2]?.kind === "IDENTIFIER" && tokens[i + 3]?.text === "(") {
            const signature = scope.signatures.get(`${tok.text}.${tokens[i + 2].text}`);
            if (signature) checkCall(tokens[i + 2], signature.params, i + 3);
            continue;
          }
          if (tokens[i + 1]?.text !== "(") continue;
          if (i > 0 && tokens[i - 1].text === ".") continue;
          if (i > 0 && (tokens[i - 1].text === "func" || tokens[i - 1].text === "event")) continue;
          if (NON_CALL_HEADS.has(tok.text)) continue;
          const params = bareSignatures.get(tok.text);
          if (params !== undefined) checkCall(tok, params, i + 1);
        }
      },
    };
  },
};
