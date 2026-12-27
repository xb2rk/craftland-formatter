/**
 * @fileoverview no-empty-block (Tier C, style, default off): empty
 * control-flow blocks without an explanatory comment. Empty function
 * and event bodies (stubs) are intentionally permitted.
 */

import { COMMENT_KINDS } from "../../resolve/tokens.mjs";

/** @param {object} context @param {number} start @param {number} end */
function hasComment(context, start, end) {
  for (const token of context.tokens) {
    if (token.start < start) continue;
    if (token.end > end) break;
    if (COMMENT_KINDS.has(token.kind)) return true;
  }
  return false;
}

/** @type {import("../engine.mjs").LintRule} */
export const noEmptyBlock = {
  id: "no-empty-block",
  description: "Disallow empty control flow blocks without comments.",
  defaultSeverity: "off",
  meta: { category: "style", tier: "C", officialOverlap: "possible", stockCode: null },

  create(context) {
    const check = (node) => {
      for (const child of node.children ?? []) {
        if (child.kind === "CodeBlock" && (child.children ?? []).length === 0) {
          if (!hasComment(context, child.start, child.end)) {
            context.report({
              node: child,
              message: "Empty control flow block. Add an explanatory comment or remove the empty block.",
            });
          }
        }
      }
    };
    return { IfStatement: check, WhileStatement: check, ForStatement: check };
  },
};
