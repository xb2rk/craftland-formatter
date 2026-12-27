/**
 * @fileoverview unknown-type (Tier B, warn): var/parameter type names that
 * resolve nowhere — not scalar, not foundational, not declared here, not
 * exported by an import. Silent when any import is unresolved (headless
 * safety). Compiler parity: Error_TypeUndefined.
 */

import {
  importedScope,
  ownFlatSymbols,
  parseSignatureParams,
  tokensInRange,
} from "../scope.mjs";

const TYPE_SYMBOL_KINDS = new Set(["Tuple", "Component", "Enum", "Graph", "Define", "Alias"]);

/** @type {import("../engine.mjs").LintRule} */
export const unknownType = {
  id: "unknown-type",
  description: "Disallow variable and parameter types that cannot be resolved.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: "Error_TypeUndefined" },

  create(context) {
    const tokens = context.syntax;
    let knownTypes = null;
    const ensureKnownTypes = () => {
      if (knownTypes) return knownTypes;
      const scope = importedScope(context);
      if (scope.unresolvedImports.length > 0) return null;
      knownTypes = new Set(scope.typeNames);
      for (const [name, symbol] of ownFlatSymbols(context)) {
        if (TYPE_SYMBOL_KINDS.has(symbol.kind)) knownTypes.add(name);
      }
      return knownTypes;
    };

    const qualifiedLastSegment = (idx) => {
      let last = tokens[idx]?.text ?? "";
      let j = idx;
      while (tokens[j + 1]?.text === "." && tokens[j + 2]?.kind === "IDENTIFIER") {
        last = tokens[j + 2].text;
        j += 2;
      }
      return last;
    };

    return {
      File() {
        const known = ensureKnownTypes();
        if (!known) return;
        for (let i = 0; i + 2 < tokens.length; i += 1) {
          if (tokens[i].text !== "var") continue;
          const typeTok = tokens[i + 2];
          if (!typeTok || !/^[A-Za-z_]/.test(typeTok.text)) continue;
          const typeName = qualifiedLastSegment(i + 2);
          if (!/^[A-Z]/.test(typeName)) continue;
          if (known.has(typeName)) continue;
          context.report({ token: typeTok, message: `Unknown type '${typeName}'.` });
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
          context.report({ token: param.typeToken, message: `Unknown type '${typeName}'.` });
        }
      },
    };
  },
};
