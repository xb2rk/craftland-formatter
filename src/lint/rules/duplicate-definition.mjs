/**
 * @fileoverview Checker rule: duplicate-definition
 *
 * Flags two top-level declarations (graph members in .fcg, header
 * declarations in .fcc) sharing one name. The compiler rejects this
 * (Error_IdentifierRedefinition, probe-verified 2026-12-12), so the
 * rule is Tier A. Names come from the symbol extractor, which is also
 * the source the editor outline uses.
 */

import { ownSymbols } from "../scope.mjs";

/** @type {import("../../types/lint.js").LintRule} */
export const duplicateDefinition = {
  id: "duplicate-definition",
  description: "Disallow two top-level declarations with the same name in one file (compiler Error_IdentifierRedefinition parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

  create(context) {
    return {
      File() {
        const symbols = ownSymbols(context);
        /** @type {any[]} declarations whose names compete in one namespace */
        const declarations = [];
        for (const symbol of symbols) {
          if (symbol.kind === "Graph") {
            for (const child of symbol.children ?? []) declarations.push(child);
          } else {
            declarations.push(symbol);
          }
        }
        const seen = new Map();
        for (const decl of declarations) {
          if (seen.has(decl.name)) {
            const range = decl.selectionRange ?? decl.range;
            context.report({
              start: range?.start?.offset ?? range?.start,
              end: range?.end?.offset ?? range?.end,
              line: range?.start?.line,
              column: range?.start?.column,
              message: `Duplicate definition of '${decl.name}'.`,
            });
          } else {
            seen.set(decl.name, decl);
          }
        }
      },
    };
  },
};
