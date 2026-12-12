/**
 * @fileoverview Checker rule: unresolved-identifier
 *
 * Flags names that cannot be resolved: qualified roots (`Name.member`)
 * and — when the foundational libraries resolved — bare Capitalized
 * identifiers that are neither declared locally, imported, nor
 * foundational. The compiler rejects such code
 * (Error_IdentifierUndefined / Error_IdentifierUndefinedInDomain).
 *
 * Lite scope (Tier B): locals are a file-wide union (no per-function
 * scope precision), lowercase bare identifiers are not checked, and
 * member chains beyond the root are not resolved. When any import of
 * the file cannot be resolved through the indexer the rule stays
 * silent instead of flooding false positives.
 */

import { importedScope, ownFlatSymbols, parseSignatureParams, syntaxTokens, tokensInRange } from "../scope.mjs";

/**
 * Collect every locally declared name in the file (parameters, `var`
 * declarations, for-loop variables) as a flat union. This is a lite
 * scope approximation: a name declared anywhere counts as known
 * everywhere in the file, which can only under-report (Tier B).
 *
 * @param {import("../../types/lint.js").LintContext} context
 * @param {readonly any[]} tokens syntax tokens
 * @returns {Set<string>}
 */
function collectLocalNames(context, tokens) {
  const locals = new Set();
  const visit = (node) => {
    if (node.kind === "Signature") {
      for (const p of parseSignatureParams(tokensInRange(tokens, node.start, node.end))) {
        locals.add(p.name);
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  if (context.tree) visit(context.tree);
  for (let i = 0; i + 1 < tokens.length; i++) {
    if ((tokens[i].text === "var" || tokens[i].text === "for") && tokens[i + 1].kind === "IDENTIFIER") {
      locals.add(tokens[i + 1].text);
    }
  }
  return locals;
}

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

        // Bare Capitalized identifiers (value/type/function positions):
        // only when foundational libraries resolved, so engine globals
        // are known and headless CI stays silent instead of flooding.
        if (!scope.foundationalResolved) return;
        const locals = collectLocalNames(context, tokens);
        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i];
          if (tok.kind !== "IDENTIFIER") continue;
          if (!/^[A-Z]/.test(tok.text) || KEYWORDS.has(tok.text)) continue;
          const prev = tokens[i - 1];
          if (prev?.text === ".") continue; // member segment, handled above
          if (tokens[i + 1]?.text === ".") continue; // qualified root, handled above
          if (prev?.text === "func" || prev?.text === "event" || prev?.text === "var") continue; // declaration name
          if (knownRoots.has(tok.text) || locals.has(tok.text) || scope.typeNames.has(tok.text)) continue;
          context.report({
            token: tok,
            message: `Unresolved identifier '${tok.text}'.`,
          });
        }
      },
    };
  },
};
