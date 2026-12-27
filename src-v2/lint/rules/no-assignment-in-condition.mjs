/**
 * @fileoverview no-assignment-in-condition (Tier B, warn, no autofix):
 * `=`/`:=` inside if/while conditions are almost always `==` typos.
 * The strict parser rejects them outright; this rule is the tolerant
 * editor-path second net. Assignments inside composite literals in the
 * condition are legitimate and excluded.
 */

/** Collect descendant spans of excluded kinds inside a condition subtree. */
function collectExcluded(node, ranges = []) {
  for (const child of node.children ?? []) {
    if (child.kind === "Collection" || child.kind === "AnonymousFunction") {
      ranges.push({ start: child.start, end: child.end });
    }
    collectExcluded(child, ranges);
  }
  return ranges;
}

/** @type {import("../engine.mjs").LintRule} */
export const noAssignmentInCondition = {
  id: "no-assignment-in-condition",
  description: "Disallow assignment operators (=, :=) in condition expressions.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: null },

  create(context) {
    const check = (node) => {
      const condition = node.children?.[0];
      if (!condition) return;
      const excluded = collectExcluded(condition);
      for (const token of context.syntax) {
        if (token.start < condition.start) continue;
        if (token.end > condition.end) break;
        if (token.text !== "=" && token.text !== ":=") continue;
        if (excluded.some((r) => token.start >= r.start && token.end <= r.end)) continue;
        context.report({
          token,
          message: token.text === ":="
            ? "Unexpected ':=' definition in condition expression. Use comparison '==' instead."
            : "Unexpected assignment operator '=' in condition expression. Did you mean '=='?",
        });
      }
    };
    return { IfStatement: check, WhileStatement: check };
  },
};
