/**
 * @fileoverview Checker rule: unresolved-identifier
 *
 * Flags qualified roots (`Name.member`) whose root name cannot be
 * resolved to an import alias, a declaration of this file, or a symbol
 * exported by an imported file. The compiler rejects such code
 * (Error_IdentifierUndefined / Error_IdentifierUndefinedInDomain).
 *
 * Lite scope (Tier B): only Capitalized qualified roots are checked.
 * Lowercase locals, bare calls, and member chains are not resolved in
 * this pass — those need the full scoped resolver (Phase 2C follow-up).
 * When any import of the file cannot be resolved through the indexer
 * (e.g. headless CI without Studio libraries), the rule stays silent
 * instead of flooding false positives.
 */

import { importedScope, ownFlatSymbols, syntaxTokens } from "../scope.mjs";

const KEYWORDS = new Set([
  "if", "else", "while", "for", "return", "var", "func", "event", "graph",
  "enum", "tuple", "component", "define", "alias", "import", "as", "from",
  "out", "in", "new", "true", "false", "null", "nil", "async", "partial", "static",
]);

/** @type {import("../../types/lint.js").LintRule} */
export const unresolvedIdentifier = {
  id: "unresolved-identifier",
  description: "Disallow qualified names whose root cannot be resolved to an import or declaration.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible" },

  create(context) {
    return {
      File() {
        if (!context.filePath) return;
        const tokens = syntaxTokens(context);
        const scope = importedScope(context);
        // Unresolvable imports may own the missing root (engine libraries
        // in headless environments) — stay silent for the whole file.
        if (scope.unresolvedImports.length > 0) return;

        const knownRoots = new Set(scope.byAlias.keys());
        for (const name of scope.exportedNames) knownRoots.add(name);
        for (const name of ownFlatSymbols(context).keys()) knownRoots.add(name);

        for (let i = 0; i + 2 < tokens.length; i++) {
          const root = tokens[i];
          if (root.kind !== "IDENTIFIER") continue;
          if (!/^[A-Z]/.test(root.text) || KEYWORDS.has(root.text)) continue;
          if (tokens[i + 1].text !== ".") continue;
          // Only the FIRST segment of a chain is a root: `A.B.C` checks A here;
          // B and C are reached with previous token "." and skipped below.
          if (i > 0 && tokens[i - 1].text === ".") continue;
          if (knownRoots.has(root.text)) continue;
          context.report({
            token: root,
            message: `Unresolved identifier '${root.text}'.`,
          });
        }
      },
    };
  },
};
