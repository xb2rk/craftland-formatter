/**
 * @fileoverview Lint rule: no-unused-imports
 *
 * Disallows imports that are declared but never referenced in the file.
 * Resolves Craftland `.fcc` engine libraries (`CorePath` from `fcconfig.json`),
 * `Temp/UGCLanguage/editorGen/EditorGenLib.fcc`, and project contract `.fcc`
 * files so unqualified type/component/enum/function usage (such as `UIWidget`
 * from `Hud.fcc` or `EResUI` from `EditorGenLib.fcc`) is recognized accurately.
 *
 * @see {@link import("../../types/lint.js").LintRule}
 */

import { resolveImportPath, getFileIndex } from "../../symbols/indexer.mjs";

/**
 * Extracts the bound identifier token from an Import node.
 * @param {readonly import("../../types/ast.js").Token[]} tokens
 * @param {import("../../types/ast.js").SyntaxNode} importNode
 * @returns {import("../../types/ast.js").Token | undefined}
 */
function getImportBindingToken(tokens, importNode) {
  const importTokens = tokens.filter(
    (t) => t.start >= importNode.start && t.end <= importNode.end && t.channel === "syntax"
  );

  // Check for 'as Alias'
  const asIndex = importTokens.findIndex((t) => t.text === "as");
  if (asIndex >= 0 && asIndex + 1 < importTokens.length) {
    return importTokens[asIndex + 1];
  }

  // Check for 'import Name from "path"'
  if (importTokens[0]?.text === "import" && importTokens[1]?.kind === "IDENTIFIER") {
    return importTokens[1];
  }

  return undefined;
}

/**
 * Extracts the literal import file path from an Import node.
 * @param {readonly import("../../types/ast.js").Token[]} tokens
 * @param {import("../../types/ast.js").SyntaxNode} importNode
 * @returns {string}
 */
function getImportPath(tokens, importNode) {
  const pathToken = tokens.find(
    (t) =>
      t.start >= importNode.start &&
      t.end <= importNode.end &&
      (t.kind === "INTERPRETED_STRING_LIT" ||
        t.kind === "RAW_STRING_LIT" ||
        t.kind === "STRING_LIT" ||
        t.text.startsWith('"'))
  );
  if (!pathToken) return "";
  const raw = pathToken.text;
  return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
}

/**
 * Computes a line-spanning deletion range for an unused import statement.
 * @param {string} sourceText
 * @param {import("../../types/ast.js").SyntaxNode} node
 * @returns {{ start: number, end: number, text: string }}
 */
function computeLineDeletionFix(sourceText, node) {
  let start = node.start;
  let end = node.end;

  if (sourceText.slice(end, end + 2) === "\r\n") {
    end += 2;
  } else if (sourceText[end] === "\n") {
    end += 1;
  } else if (start > 0 && sourceText[start - 1] === "\n") {
    if (sourceText.slice(start - 2, start) === "\r\n") {
      start -= 2;
    } else {
      start -= 1;
    }
  }

  return { start, end, text: "" };
}

/** @type {import("../../types/lint.js").LintRule} */
export const noUnusedImports = {
  id: "no-unused-imports",
  description: "Disallow imports that are never used in the file.",
  defaultSeverity: "warn",
  meta: { category: "hygiene", tier: "B", officialOverlap: "possible" },

  create(context) {
    /** @type {Array<{ node: import("../../types/ast.js").SyntaxNode, token: import("../../types/ast.js").Token, rawPath: string }>} */
    const importBindings = [];

    return {
      Import(node) {
        const token = getImportBindingToken(context.tokens, node);
        const rawPath = getImportPath(context.tokens, node);
        if (token) {
          importBindings.push({ node, token, rawPath });
        }
      },

      "File:exit"() {
        if (importBindings.length === 0) return;

        // Find the end offset of the import section
        let lastImportEnd = 0;
        for (const item of importBindings) {
          if (item.node.end > lastImportEnd) {
            lastImportEnd = item.node.end;
          }
        }

        // Collect all identifier/syntax token texts occurring after the imports
        const usedIdentifiers = new Set();
        for (const token of context.tokens) {
          if (token.start >= lastImportEnd && token.channel === "syntax") {
            usedIdentifiers.add(token.text);
          }
        }

        // Check each import binding
        for (const { node, token, rawPath } of importBindings) {
          // 1. Direct match: The imported alias or identifier is referenced directly (e.g. Math.Max, Res.UI)
          if (usedIdentifiers.has(token.text)) {
            continue;
          }

          // 2. StdLibrary.fcc & EditorGenLib.fcc are foundational header imports in Craftland FC
          const lowerPath = rawPath.toLowerCase();
          if (lowerPath === "stdlibrary.fcc" || lowerPath === "editorgenlib.fcc") {
            continue;
          }

          // 3. Resolve the target .fcc / .fcg file (including CorePath engine .fcc libraries
          //    like Hud.fcc, Convert.fcc, Animation.fcc and project Contracts/*.fcc) and check
          //    whether ANY top-level or nested symbol declared in that file is used unqualified.
          if (context.filePath && rawPath) {
            try {
              const resolved = resolveImportPath(context.filePath, rawPath);
              if (resolved) {
                const targetIndex = getFileIndex(resolved);
                if (targetIndex) {
                  let anyExportUsed = false;
                  if (targetIndex.flatSymbols && targetIndex.flatSymbols.size > 0) {
                    for (const symName of targetIndex.flatSymbols.keys()) {
                      if (usedIdentifiers.has(symName)) {
                        anyExportUsed = true;
                        break;
                      }
                    }
                  } else if (targetIndex.symbols && targetIndex.symbols.length > 0) {
                    anyExportUsed = targetIndex.symbols.some((s) => usedIdentifiers.has(s.name));
                  }
                  if (anyExportUsed) {
                    continue;
                  }
                }
              } else if (!rawPath.startsWith(".") && lowerPath.endsWith(".fcc")) {
                // If an engine .fcc could not be resolved on disk (e.g. headless CI without Studio installed),
                // do not falsely warn on standard library .fcc imports.
                continue;
              }
            } catch {
              // Ignore resolution error
            }
          }

          const fix = computeLineDeletionFix(context.sourceText, node);

          context.report({
            token,
            message: `Import '${token.text}' is declared but its symbols are never used in this file.`,
            fix: {
              ...fix,
              title: `Remove unused import '${token.text}'`,
              applicability: "safe",
            },
          });
        }
      },
    };
  },
};
