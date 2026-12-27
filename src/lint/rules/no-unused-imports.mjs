/**
 * @fileoverview no-unused-imports (Tier B, warn, fixable): an import whose
 * alias and exported symbols never appear as identifiers after the import
 * block. StdLibrary/EditorGenLib are foundational and exempt; unresolved
 * engine .fcc imports in headless runs are exempt (cannot prove unused).
 * Cross-file export usage resolves through the workspace index.
 */

import { CR, LF } from "../../core/chars.mjs";
import { tokensInRange } from "../scope.mjs";

/** Line-spanning deletion fix for an unused import statement. */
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
export const noUnusedImports = {
  id: "no-unused-imports",
  description: "Disallow imports that are never used in the file.",
  defaultSeverity: "warn",
  meta: { category: "hygiene", tier: "B", officialOverlap: "possible", stockCode: null },

  create(context) {
    const bindings = [];
    return {
      Import(node) {
        const toks = tokensInRange(context.syntax, node.start, node.end);
        const asIndex = toks.findIndex((t) => t.text === "as");
        const token = asIndex >= 0 ? toks[asIndex + 1] : toks[1];
        const pathToken = toks.find((t) =>
          t.kind === "INTERPRETED_STRING_LIT" || t.kind === "RAW_STRING_LIT");
        if (!token || !pathToken) return;
        bindings.push({ node, token, rawPath: pathToken.text.slice(1, -1) });
      },

      "File:exit"() {
        if (bindings.length === 0) return;
        let lastImportEnd = 0;
        for (const item of bindings) lastImportEnd = Math.max(lastImportEnd, item.node.end);

        const usedIdentifiers = new Set();
        for (const token of context.syntax) {
          if (token.start >= lastImportEnd) usedIdentifiers.add(token.text);
        }

        for (const { node, token, rawPath } of bindings) {
          if (usedIdentifiers.has(token.text)) continue;
          const lowerPath = rawPath.toLowerCase();
          if (lowerPath === "stdlibrary.fcc" || lowerPath === "editorgenlib.fcc") continue;

          let resolved = null;
          if (context.filePath && context.index && rawPath) {
            resolved = context.index.resolveImport(context.filePath, { path: rawPath });
          }
          if (resolved) {
            const entry = context.index.getEntry(resolved);
            let anyUsed = false;
            if (entry) {
              for (const name of entry.flatSymbols.keys()) {
                if (usedIdentifiers.has(name)) { anyUsed = true; break; }
              }
            }
            if (anyUsed) continue;
          } else if (context.filePath && !rawPath.startsWith(".") && lowerPath.endsWith(".fcc")) {
            // Headless exemption applies only when resolution was actually
            // attempted (a file path was given); in-memory sources with no
            // path still report genuinely unused imports.
            continue;
          }

          context.report({
            token,
            message: `Import '${token.text}' is declared but its symbols are never used in this file.`,
            fix: {
              ...computeLineDeletionFix(context.sourceText, node),
              title: `Remove unused import '${token.text}'`,
              applicability: "safe",
            },
          });
        }
      },
    };
  },
};
