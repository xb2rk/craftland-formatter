/**
 * @fileoverview Printer handlers for files and declarations. Most of
 * these are token sequences (name/type/initializer/block) whose layout
 * the core entry/block machinery already handles; they are registered
 * explicitly so the dispatch table documents the full node inventory.
 */

/** @param {import("../core.mjs").PrinterContext} ctx @param {object} node */
const generic = (ctx, node) => ctx.printGeneric(node);

export const declarationHandlers = {
  File: (ctx, node) => ctx.printEntries(ctx.partsOf(node), "File"),
  Import: generic,
  Graph: generic,
  GraphBlock: (ctx, node) => ctx.printBlock(node),
  DeclarationBlock: (ctx, node) => ctx.printBlock(node),
  CodeBlock: (ctx, node) => ctx.printBlock(node),
  Function: generic,
  AnonymousFunction: generic,
  EventListener: generic,
  Field: generic,
  Property: generic,
  Enum: generic,
  EnumMember: generic,
  Tuple: generic,
  Component: generic,
  TypeDefine: generic,
  AliasDefine: generic,
  FuncPointDefine: generic,
};
