/**
 * @fileoverview Lint rule: no-duplicate-imports
 *
 * Disallows reusing the same import alias (or from-member binding) within
 * one file — the compiler rejects exactly this case
 * (Error_PackageAliasDuplicate, probe-verified 2026-12-12).
 *
 * Importing the same module path under DIFFERENT aliases is legal FC
 * (the compiler accepts it when both aliases are used), so this rule
 * must not flag same-path imports. The previous version flagged the
 * path itself and errored on legal code; that branch was removed.
 *
 * @see {@link import("../../types/lint.js").LintRule}
 */

/**
 * Extracts the module path token and optional alias token from an Import node.
 * @param {readonly import("../../types/ast.js").Token[]} tokens
 * @param {import("../../types/ast.js").SyntaxNode} importNode
 * @returns {{ pathToken?: import("../../types/ast.js").Token, aliasToken?: import("../../types/ast.js").Token }}
 */
function getImportDetails(tokens, importNode) {
  const importTokens = tokens.filter(
    (t) => t.start >= importNode.start && t.end <= importNode.end && t.channel === "syntax"
  );

  let pathToken;
  let aliasToken;
  let fromMemberToken;

  for (let i = 0; i < importTokens.length; i++) {
    const t = importTokens[i];
    if (
      t.kind === "INTERPRETED_STRING_LIT" ||
      t.kind === "RAW_STRING_LIT" ||
      t.kind === "STRING_LIT" ||
      t.text.startsWith('"')
    ) {
      pathToken = t;
    }
    if (t.text === "as" && i + 1 < importTokens.length) {
      aliasToken = importTokens[i + 1];
    }
    if (t.text === "from" && i >= 1 && importTokens[0]?.text === "import") {
      fromMemberToken = importTokens[1];
    }
  }

  return { pathToken, aliasToken, fromMemberToken };
}

/** @type {import("../../types/lint.js").LintRule} */
export const noDuplicateImports = {
  id: "no-duplicate-imports",
  description: "Disallow duplicate import aliases within one file (compiler Error_PackageAliasDuplicate parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

  create(context) {
    /** @type {Map<string, import("../../types/ast.js").Token>} */
    const seenBindings = new Map();

    return {
      Import(node) {
        const { aliasToken, fromMemberToken } = getImportDetails(context.tokens, node);
        // Binding name introduced by this import: explicit alias if
        // present, otherwise the from-member (`import Res from "..."`).
        const bindingToken = aliasToken ?? fromMemberToken;
        if (!bindingToken) return;
        const binding = bindingToken.text;
        if (seenBindings.has(binding)) {
          context.report({
            token: bindingToken,
            message: `Import alias '${binding}' is already used by another import in this file.`,
          });
        } else {
          seenBindings.set(binding, bindingToken);
        }
      },
    };
  },
};
