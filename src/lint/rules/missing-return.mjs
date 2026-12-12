/**
 * @fileoverview Checker rule: missing-return
 *
 * Flags functions with a declared non-void return type whose body does
 * not guarantee a return on every path. The compiler rejects such
 * functions (Error_MissingReturn, probe-verified 2026-12-12) → Tier A.
 *
 * Analysis is intentionally conservative (may under-report, never
 * over-claim): a block guarantees a return iff its last statement is a
 * `return`, or an if/else-if/else chain where every branch block
 * recursively guarantees a return. Loops never guarantee a return in
 * this pass (even `while (true)`), matching the conservative contract.
 */

import { syntaxTokens, tokensInRange } from "../scope.mjs";

/**
 * @param {any} block CodeBlock node
 * @param {readonly any[]} tokens syntax tokens (for first-token checks)
 * @returns {boolean}
 */
function blockGuaranteesReturn(block, tokens) {
  const children = block?.children ?? [];
  // A block guarantees a return when ANY top-level statement does:
  // preceding statements may fall through to it, and anything after a
  // guaranteeing statement is unreachable (its own lint concern).
  return children.some((child) => statementGuaranteesReturn(child, tokens));
}

/**
 * @param {any} node Statement or ControlFlow node
 * @param {readonly any[]} tokens syntax tokens (for first-token checks)
 * @returns {boolean}
 */
function statementGuaranteesReturn(node, tokens) {
  if (node.kind === "Statement") {
    const first = tokensInRange(tokens, node.start, node.end)[0];
    return first?.text === "return";
  }
  if (node.kind === "ControlFlow") {
    // Parser shapes (verified against the CST):
    // - if/while:      [Condition, CodeBlock]
    // - if/else:       [Condition, CodeBlock, ControlFlow(else)] where the
    //   else ControlFlow carries an EMPTY Condition (start === end) and
    //   one CodeBlock.
    // - else-if chain: [Condition, CodeBlock, ControlFlow(if...)] where
    //   the nested ControlFlow has a non-empty Condition, or a bare
    //   [ControlFlow] wrapper from `else if` parsing.
    const children = node.children ?? [];
    const blocks = children.filter((c) => c.kind === "CodeBlock");
    const nested = children.filter((c) => c.kind === "ControlFlow");
    if (blocks.length === 0) {
      // else-if wrapper node: every nested branch must guarantee.
      return nested.length > 0 && nested.every((c) => statementGuaranteesReturn(c, tokens));
    }
    if (nested.length === 0) return false; // no else branch: cannot guarantee
    const thenOk = blockGuaranteesReturn(blocks[0], tokens);
    const elseOk = nested.every((branch) => {
      const cond = (branch.children ?? []).find((c) => c.kind === "Condition");
      const branchBlock = (branch.children ?? []).find((c) => c.kind === "CodeBlock");
      if (cond && cond.start === cond.end && branchBlock) {
        return blockGuaranteesReturn(branchBlock, tokens); // unconditional else
      }
      return statementGuaranteesReturn(branch, tokens); // else-if chain
    });
    return thenOk && elseOk;
  }
  return false;
}

/** @type {import("../../types/lint.js").LintRule} */
export const missingReturn = {
  id: "missing-return",
  description: "Disallow functions with a declared return type that can finish without returning.",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

  create(context) {
    const tokens = syntaxTokens(context);
    return {
      Function(node) {
        const signature = (node.children ?? []).find((c) => c.kind === "Signature");
        const body = (node.children ?? []).find((c) => c.kind === "CodeBlock");
        if (!signature || !body) return;
        // The Signature node's span covers only the parameter list in
        // parens; the return type sits between signature.end and the
        // body block. (Verified against the CST shape 2026-12-12.)
        const returnType = tokens
          .filter((t) => t.start >= signature.end && t.end <= body.start)
          .map((t) => t.text)
          .join("")
          .trim();
        if (!returnType || returnType === "void") return;
        if (blockGuaranteesReturn(body, tokens)) return;
        // Report at the function name (first identifier after func keyword).
        const nodeTokens = tokensInRange(tokens, node.start, node.end);
        const nameToken = nodeTokens.find((t) => t.kind === "IDENTIFIER");
        context.report({
          token: nameToken,
          message: `Function with return type '${returnType}' can finish without returning a value.`,
        });
      },
    };
  },
};
