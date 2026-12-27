/**
 * @fileoverview Printer handlers for statements and control flow.
 * Headers never split at commas (GRAMMAR §12.7); long logical conditions
 * break at top-level &&/|| with continuation indent. Switch clauses sit
 * flush with the switch keyword and their bodies indent one level
 * (canonical shape from GRAMMAR §7.10).
 */

import { concat, group, text } from "../doc.mjs";

/**
 * Print a condition/header expression, optionally stripping one redundant
 * pair of wrapping parens when `syntax.canonicalHeaders` is canonical.
 * @param {import("../core.mjs").PrinterContext} ctx
 * @param {import("../../syntax/ast.mjs").SyntaxNode} expr
 */
function conditionDoc(ctx, expr) {
  if (ctx.style.syntax.canonicalHeaders === "canonical" &&
      expr.children.length === 1 && expr.children[0].kind === "Parenthesized") {
    const paren = expr.children[0];
    const { open, close } = ctx.openClose(paren);
    if (open?.text === "(" && close?.text === ")") {
      const interior = ctx.parts(paren, open.end, close.start);
      return group(ctx.printParts(interior, "Condition"), ctx.logicalMode(interior));
    }
  }
  return ctx.printNode(expr);
}

/**
 * @param {import("../core.mjs").PrinterContext} ctx
 * @param {import("../../syntax/ast.mjs").SyntaxNode} node
 * @param {string} keyword
 */
function controlDoc(ctx, node, keyword) {
  const [head, block, elseChild] = node.children;
  let doc = concat(text(keyword + " "), conditionDoc(ctx, head), text(" "), ctx.printNode(block));
  if (elseChild) {
    doc = concat(doc, text(" else "), ctx.printNode(elseChild));
  }
  return doc;
}

/** @param {import("../core.mjs").PrinterContext} ctx @param {object} node */
const generic = (ctx, node) => ctx.printGeneric(node);

export const statementHandlers = {
  IfStatement: (ctx, node) => controlDoc(ctx, node, "if"),
  WhileStatement: (ctx, node) => controlDoc(ctx, node, "while"),
  ForStatement: (ctx, node) => controlDoc(ctx, node, "for"),
  SwitchStatement: generic,
  SwitchBlock: (ctx, node) => ctx.printSwitchBlock(node),
  SwitchClause: (ctx, node) => ctx.printSwitchClause(node),
  ReturnStatement: generic,
  BreakStatement: generic,
  ContinueStatement: generic,
  ExpressionStatement: generic,
  LocalVariable: generic,
  Assignment: generic,
  SelfAssignment: generic,
  FunctionPointAssignment: generic,
};
