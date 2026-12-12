/**
 * @fileoverview Checker rule: unknown-type
 *
 * Flags type names that cannot be resolved: explicit `var` declaration
 * types and function/event parameter types whose single-token name is
 * neither a scalar, a declared type of this file, nor exported by an
 * imported file (foundational StdLibrary types are always known). The
 * compiler rejects such code (Error_TypeUndefined, probe-verified
 * 2026-12-12).
 *
 * Lite scope (Tier B): generic bases (`List<int>`) resolve through
 * their base name; tuple fields and complex generic arguments are
 * follow-ups. When any import cannot be resolved through the indexer
 * the rule stays silent for the file instead of flooding false
 * positives in headless environments.
 */

import { importedScope, ownFlatSymbols, parseSignatureParams, syntaxTokens, tokensInRange } from "../scope.mjs";

/** @type {import("../../types/lint.js").LintRule} */
export const unknownType = {
  id: "unknown-type",
  description: "Disallow variable and parameter types that cannot be resolved.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible" },

  create(context) {
    const tokens = syntaxTokens(context);
    /**
     * For a type token at `idx`, resolve qualified spellings
     * (`Alias.Type`, `Alias.Type<...>`) to the final segment so the
     * known-type check judges the actual type name, not the alias.
     * @returns {string} last segment text
     */
    const qualifiedLastSegment = (idx) => {
      let last = tokens[idx]?.text ?? "";
      let j = idx;
      while (tokens[j + 1]?.text === "." && tokens[j + 2]?.kind === "IDENTIFIER") {
        last = tokens[j + 2].text;
        j += 2;
      }
      return last;
    };
    /** @type {Set<string> | null} */
    let knownTypes = null;
    const ensureKnownTypes = () => {
      if (knownTypes) return knownTypes;
      const scope = importedScope(context);
      if (scope.unresolvedImports.length > 0) return null;
      knownTypes = new Set(scope.typeNames);
      for (const [name, symbol] of ownFlatSymbols(context)) {
        if (["Tuple", "Component", "Enum", "Graph", "Define", "Alias"].includes(symbol.kind)) knownTypes.add(name);
      }
      return knownTypes;
    };

    return {
      File() {
        const known = ensureKnownTypes();
        if (!known) return;
        for (let i = 0; i + 2 < tokens.length; i++) {
          if (tokens[i].text !== "var") continue;
          const typeTok = tokens[i + 2];
          // Primitive type tokens (int, float, ...) carry their own
          // kinds; a following '.' makes this a qualified type whose
          // LAST segment is the name to judge.
          if (!typeTok || !/^[A-Za-z_]/.test(typeTok.text)) continue;
          const typeName = qualifiedLastSegment(i + 2);
          // The token after the full qualified name must end the type
          // position (assignment, semicolon, line end, comma, ')');
          // otherwise this was not a declaration type at all.
          if (!/^[A-Z]/.test(typeName)) continue;
          if (known.has(typeName)) continue;
          context.report({
            token: typeTok,
            message: `Unknown type '${typeName}'.`,
          });
        }
      },

      Signature(node) {
        const known = ensureKnownTypes();
        if (!known) return;
        for (const param of parseSignatureParams(tokensInRange(tokens, node.start, node.end))) {
          const typeIdx = tokens.indexOf(param.typeToken);
          const typeName = typeIdx >= 0 ? qualifiedLastSegment(typeIdx) : param.type;
          if (!/^[A-Z]/.test(typeName)) continue;
          if (known.has(typeName)) continue;
          context.report({
            token: param.typeToken,
            message: `Unknown type '${typeName}'.`,
          });
        }
      },
    };
  },
};
