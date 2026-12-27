/**
 * @fileoverview no-unreachable-code (Tier B, warn): statements after an
 * unconditional return/break/continue in the same block never execute.
 */

const TERMINAL_KINDS = new Set(["ReturnStatement", "BreakStatement", "ContinueStatement"]);

/** @type {import("../engine.mjs").LintRule} */
export const noUnreachableCode = {
  id: "no-unreachable-code",
  description: "Disallow unreachable code following return, break, or continue statements.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: null },

  create(context) {
    return {
      CodeBlock(node) {
        const statements = node.children ?? [];
        for (let i = 0; i < statements.length - 1; i += 1) {
          const stmt = statements[i];
          if (!TERMINAL_KINDS.has(stmt.kind)) continue;
          const keyword = stmt.kind === "ReturnStatement" ? "return"
            : stmt.kind === "BreakStatement" ? "break" : "continue";
          context.report({
            node: statements[i + 1],
            message: `Unreachable code after '${keyword}'.`,
          });
          break;
        }
      },
    };
  },
};
