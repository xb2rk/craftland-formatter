/**
 * @fileoverview no-zero-step-for-loop (Tier A, error): `for i = 0, 10, 0`
 * would spin the game tick forever.
 */

import { tokensInRange } from "../scope.mjs";

/** @type {import("../engine.mjs").LintRule} */
export const noZeroStepForLoop = {
  id: "no-zero-step-for-loop",
  description: "Disallow numeric for loops with a step of 0 (causes infinite loop freeze).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible", stockCode: null },

  create(context) {
    return {
      ForStatement(node) {
        const header = node.children?.[0];
        if (!header) return;
        const tokens = tokensInRange(context.syntax, header.start, header.end);
        if (tokens.some((t) => t.text === "in")) return;

        let parenDepth = 0;
        let bracketDepth = 0;
        let braceDepth = 0;
        const commaIndices = [];
        for (let i = 0; i < tokens.length; i += 1) {
          const t = tokens[i];
          if (t.text === "(") parenDepth += 1;
          else if (t.text === ")") parenDepth -= 1;
          else if (t.text === "[") bracketDepth += 1;
          else if (t.text === "]") bracketDepth -= 1;
          else if (t.text === "{") braceDepth += 1;
          else if (t.text === "}") braceDepth -= 1;
          else if (t.text === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
            commaIndices.push(i);
          }
        }
        if (commaIndices.length < 2) return;
        const stepTokens = tokens.slice(commaIndices[1] + 1);
        const message = "For loop step is 0, which causes an infinite loop and freezes the game execution.";
        if (stepTokens.length === 1 && stepTokens[0].text === "0") {
          context.report({ token: stepTokens[0], message });
        } else if (
          stepTokens.length === 2 &&
          (stepTokens[0].text === "+" || stepTokens[0].text === "-") &&
          stepTokens[1].text === "0"
        ) {
          context.report({
            start: stepTokens[0].start,
            end: stepTokens[1].end,
            line: stepTokens[0].line,
            column: stepTokens[0].column,
            message,
          });
        }
      },
    };
  },
};
