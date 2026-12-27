/**
 * @fileoverview Typed AST model shared by parser, printer, resolve, lint and
 * symbols. Node kinds are named constants (never bare strings at call sites)
 * so a new grammatical construct is added here, in the parser, and in the
 * printer dispatch in the same increment.
 *
 * @typedef {{ start: number, end: number }} Span UTF-16 code-unit offsets, end exclusive.
 * @typedef {{ kind: string, start: number, end: number, children: SyntaxNode[] }} SyntaxNode
 * @typedef {{
 *   kind: "line-comment" | "block-comment", text: string,
 *   start: number, end: number,
 *   attachment: "leading" | "trailing" | "standalone"
 * }} Trivia Comment trivia with its attachment decided by the parser.
 */

/** Closed set of AST node kinds. Extension happens by editing this list. */
export const NodeKind = Object.freeze({
  File: "File",
  Import: "Import",
  Graph: "Graph",
  GraphBlock: "GraphBlock",
  DeclarationBlock: "DeclarationBlock",
  CodeBlock: "CodeBlock",
  Function: "Function",
  AnonymousFunction: "AnonymousFunction",
  EventListener: "EventListener",
  Field: "Field",
  Property: "Property",
  Enum: "Enum",
  EnumMember: "EnumMember",
  Tuple: "Tuple",
  Component: "Component",
  TypeDefine: "TypeDefine",
  AliasDefine: "AliasDefine",
  FuncPointDefine: "FuncPointDefine",
  Decorator: "Decorator",
  Signature: "Signature",
  ParameterList: "ParameterList",
  Parameter: "Parameter",
  Result: "Result",
  OutArgument: "OutArgument",
  ReturnStatement: "ReturnStatement",
  BreakStatement: "BreakStatement",
  ContinueStatement: "ContinueStatement",
  ExpressionStatement: "ExpressionStatement",
  LocalVariable: "LocalVariable",
  Assignment: "Assignment",
  SelfAssignment: "SelfAssignment",
  FunctionPointAssignment: "FunctionPointAssignment",
  IfStatement: "IfStatement",
  ForStatement: "ForStatement",
  WhileStatement: "WhileStatement",
  SwitchStatement: "SwitchStatement",
  SwitchBlock: "SwitchBlock",
  SwitchClause: "SwitchClause",
  Expression: "Expression",
  Call: "Call",
  Index: "Index",
  MemberAccess: "MemberAccess",
  Parenthesized: "Parenthesized",
  TypeRef: "TypeRef",
  TypeArguments: "TypeArguments",
  FuncType: "FuncType",
  Collection: "Collection",
  LocalizedString: "LocalizedString",
});

const KIND_SET = new Set(Object.values(NodeKind));

/**
 * @param {unknown} value
 * @returns {boolean} True when the value is one of the closed NodeKind names.
 */
export function isNodeKind(value) {
  return typeof value === "string" && KIND_SET.has(value);
}

/**
 * Build one AST node. Children are copied so callers may reuse their arrays.
 * @param {string} kind One of NodeKind values.
 * @param {number} start First offset of the node.
 * @param {number} end Offset one past the node.
 * @param {readonly SyntaxNode[]} [children]
 * @returns {SyntaxNode}
 */
export function createNode(kind, start, end, children = []) {
  if (!isNodeKind(kind)) {
    throw new TypeError("Unknown AST node kind: " + String(kind));
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    throw new RangeError("Invalid node span: " + start + ".." + end);
  }
  return { kind, start, end, children: [...children] };
}
