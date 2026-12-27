/**
 * @fileoverview missing-return (Tier A, error): a function with a declared
 * result type can finish without returning (Error_MissingReturn).
 * Conservative analysis: a block guarantees a return when any top-level
 * statement does — a return, or an if/else chain where every branch does.
 * Loops never guarantee (even `while (true)`).
 */

import { tokensInRange } from "../scope.mjs";
import { formatTokenSequence } from "../../resolve/tokens.mjs";

/** @param {object} block @returns {boolean} */
function blockGuaranteesReturn(block) {
  return (block?.children ?? []).some((child) => statementGuaranteesReturn(child));
}

/** @param {object} node @returns {boolean} */
function statementGuaranteesReturn(node) {
  if (node.kind === "ReturnStatement") return true;
  if (node.kind !== "IfStatement") return false;
  const [, thenBlock, elseChild] = node.children;
  if (!thenBlock || thenBlock.kind !== "CodeBlock" || !elseChild) return false;
  if (!blockGuaranteesReturn(thenBlock)) return false;
  if (elseChild.kind === "CodeBlock") return blockGuaranteesReturn(elseChild);
  if (elseChild.kind === "IfStatement") return statementGuaranteesReturn(elseChild);
  return false;
}

/** @type {import("../engine.mjs").LintRule} */
export const missingReturn = {
  id: "missing-return",
  description: "Disallow functions with a declared return type that can finish without returning.",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible", stockCode: "Error_MissingReturn" },

  create(context) {
    const check = (node) => {
      const signature = node.children.find((c) => c.kind === "Signature");
      const body = node.children.find((c) => c.kind === "CodeBlock");
      const result = signature?.children.find((c) => c.kind === "Result");
      if (!signature || !body || !result) return;
      const returnType = formatTokenSequence(tokensInRange(context.syntax, result.start, result.end)).trim();
      if (!returnType || returnType === "void") return;
      if (blockGuaranteesReturn(body)) return;
      const nodeTokens = tokensInRange(context.syntax, node.start, node.end);
      const nameToken = nodeTokens.find((t) => t.kind === "IDENTIFIER");
      if (!nameToken) return;
      context.report({
        token: nameToken,
        message: `Function with return type '${returnType}' can finish without returning a value.`,
      });
    };
    return { Function: check, AnonymousFunction: check };
  },
};
