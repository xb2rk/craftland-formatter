/**
 * @fileoverview no-duplicate-imports (Tier A, error): same binding name
 * imported twice in one file (compiler Error_PackageAliasDuplicate).
 * Same module under different aliases is legal and never flagged.
 */

import { tokensInRange } from "../scope.mjs";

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
          });
        } else {
          seen.set(binding, bindingToken);
        }
      },
    };
  },
};
