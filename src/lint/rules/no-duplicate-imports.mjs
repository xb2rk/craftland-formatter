/**
 * @fileoverview no-duplicate-imports (Tier A, error): same binding name
 * imported twice in one file (compiler Error_PackageAliasDuplicate).
 * Same module under different aliases is legal and never flagged.
 */

import { CR, LF } from "../../core/chars.mjs";
import { tokensInRange } from "../scope.mjs";

/** Line-spanning deletion fix for a redundant duplicate import statement. */
function computeLineDeletionFix(sourceText, node) {
  let start = node.start;
  let end = node.end;
  if (sourceText.slice(end, end + 2) === CR + LF) {
    end += 2;
  } else if (sourceText[end] === LF) {
    end += 1;
  } else if (start > 0 && sourceText[start - 1] === LF) {
    start -= sourceText.slice(start - 2, start) === CR + LF ? 2 : 1;
  }
  return { start, end, text: "" };
}

/** @type {import("../engine.mjs").LintRule} */
export const noDuplicateImports = {
  id: "no-duplicate-imports",
  description: "Disallow duplicate import aliases within one file (compiler Error_PackageAliasDuplicate parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible", stockCode: "Error_PackageAliasDuplicate" },

  create(context) {
    const seen = new Map();
    return {
      Import(node) {
        const toks = tokensInRange(context.syntax, node.start, node.end);
        const asIndex = toks.findIndex((t) => t.text === "as");
        const bindingToken = asIndex >= 0 ? toks[asIndex + 1] : toks[1];
        if (!bindingToken) return;
        const binding = bindingToken.text;
        if (seen.has(binding)) {
          context.report({
            token: bindingToken,
            message: `Import alias '${binding}' is already used by another import in this file.`,
            fix: {
              ...computeLineDeletionFix(context.sourceText, node),
              title: `Remove duplicate import '${binding}'`,
              applicability: "safe",
            },
          });
        } else {
          seen.set(binding, bindingToken);
        }
      },
    };
  },
};
