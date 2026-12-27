/**
 * @fileoverview Printer handlers for expressions, types and signatures.
 * Delimited groups (call/collection/params) share the core group printer;
 * everything else is a token sequence whose spacing is decided centrally.
 */

import { group } from "../doc.mjs";

/** @param {import("../core.mjs").PrinterContext} ctx @param {object} node */
const generic = (ctx, node) => ctx.printGeneric(node);

export const expressionHandlers = {
  Expression: (ctx, node, hint) =>
    group(ctx.printParts(ctx.partsOf(node), "Expression", hint), ctx.logicalMode(ctx.partsOf(node))),
  Call: (ctx, node, hint) => ctx.printGroup(node, hint),
  Parenthesized: (ctx, node) => ctx.printGroup(node),
  Index: (ctx, node) => ctx.printGroup(node),
  Collection: (ctx, node) => ctx.printGroup(node),
  LocalizedString: (ctx, node) => ctx.printGroup(node),
  TypeArguments: (ctx, node) => ctx.printGroup(node),
  ParameterList: (ctx, node) => ctx.printGroup(node),
  Decorator: (ctx, node) => ctx.printGroup(node),
  Signature: generic,
  Parameter: generic,
  Result: generic,
  TypeRef: generic,
  FuncType: generic,
  MemberAccess: generic,
  OutArgument: generic,
};
