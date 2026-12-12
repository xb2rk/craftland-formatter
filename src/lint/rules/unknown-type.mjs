/**
 * @fileoverview Checker rule: unknown-type
 *
 * Flags `var` declarations whose explicit single-token type name is not
 * known: not a scalar, not a generic container, not declared in this
 * file, and not exported by any imported file. The compiler rejects
 * such code (Error_TypeUndefined, probe-verified 2026-12-12).
 *
 * Lite scope (Tier B): only `var name Type` declarations with a plain
 * Capitalized type token are checked. Generic types (`List<T>`),
 * parameter types, and tuple fields are follow-ups once the resolver
 * carries per-declaration types. When an import cannot be resolved
 * through the indexer the rule stays silent for the file.
 */

import { importedScope, ownFlatSymbols, syntaxTokens } from "../scope.mjs";

/** @type {import("../../types/lint.js").LintRule} */
export const unknownType = {
  id: "unknown-type",
  description: "Disallow variable declarations whose explicit type name cannot be resolved.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible" },

  create(context) {
    return {
      File() {
        if (!context.filePath) return;
        const scope = importedScope(context);
        if (scope.unresolvedImports.length > 0) return;
        const knownTypes = new Set(scope.typeNames);
        for (const [name, symbol] of ownFlatSymbols(context)) {
          if (["Tuple", "Component", "Enum", "Graph", "Define", "Alias"].includes(symbol.kind)) knownTypes.add(name);
        }
        const tokens = syntaxTokens(context);
        for (let i = 0; i + 2 < tokens.length; i++) {
          if (tokens[i].text !== "var") continue;
          const nameTok = tokens[i + 1];
          const typeTok = tokens[i + 2];
          if (!nameTok || !typeTok) continue;
          if (nameTok.kind !== "IDENTIFIER" || typeTok.kind !== "IDENTIFIER") continue;
          if (!/^[A-Z]/.test(typeTok.text)) continue;
          // Generic base (List<...>) is handled by ALWAYS_KNOWN_TYPES;
          // a following '<' means parameterized — its base was just checked.
          if (knownTypes.has(typeTok.text)) continue;
          context.report({
            token: typeTok,
            message: `Unknown type '${typeTok.text}'.`,
          });
        }
      },
    };
  },
};
