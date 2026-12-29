/**
 * @fileoverview Whitespace selection between adjacent printable parts.
 *
 * The separator is a pure function of the two neighbouring parts, the
 * enclosing owner kind, and the part before them (needed to tell unary
 * from binary signs). Rule order matters and mirrors the proven v1
 * contract (GRAMMAR §12.2–§12.4): comments/ignored, preserve-breaks,
 * shift glue, unary cling, commas/logical, operator spacing, then
 * block/group/delimiter attachment. Style options may compact operator
 * spacing but never override mandatory separators (`as`, repeated signs).
 */

import { emptyText, hardline, line, softline, spaceText, text } from "./doc.mjs";
import { COMMENT_KINDS, hasLineBreakInRange } from "./parts.mjs";

const ASSIGN_SIGNS = new Set(["=", ":="]);
const ASSIGNMENT_OPERATORS = new Set([
  "=", ":=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=",
]);
const BINARY_OPERATORS = new Set([
  "+", "-", "*", "/", "%", "&", "|", "^", "&&", "||", "==", "!=",
  "<", ">", "<=", ">=", "as", "in",
]);
const PREFIX_SIGNS = new Set(["+", "-", "~", "!"]);
const PREFIX_CONTEXTS = new Set([
  ...ASSIGNMENT_OPERATORS, ...BINARY_OPERATORS, "+", "-", "!", "~",
  "return", "(", "[", "{", ",", ":",
]);
const INFIX_WORDS = new Set(["as", "in"]);
const PAREN_LEFT_SIGNS = new Set(["!", "~", "(", "[", "."]);
const GROUP_LEFT_EXCLUSIONS = new Set(["=", ":=", "return", "var"]);

export const BLOCK_KINDS = new Set(["GraphBlock", "CodeBlock", "DeclarationBlock", "SwitchBlock"]);
export const GROUP_KINDS = new Set([
  "Signature", "ParameterList", "Call", "Parenthesized", "Index",
  "Collection", "TypeArguments", "LocalizedString", "Decorator", "FuncType",
]);

/**
 * @param {string} source
 * @param {import("./style.mjs").FormatStyle} style
 * @param {import("./parts.mjs").Part} previous
 * @param {import("./parts.mjs").Part} current
 * @param {string} owner
 * @param {import("./parts.mjs").Part} [beforePrevious]
 * @returns {import("./doc.mjs").Doc}
 */
export function separator(source, style, previous, current, owner, beforePrevious) {
  const hadBreak = hasLineBreakInRange(source, previous.end, current.start);
  const prevIsComment = previous.type === "token" && COMMENT_KINDS.has(previous.token.kind);
  const nextIsComment = current.type === "token" && COMMENT_KINDS.has(current.token.kind);

  if (previous.type === "ignored" || current.type === "ignored") {
    return hadBreak ? hardline : spaceText;
  }
  if (prevIsComment || nextIsComment) {
    return previous.token?.kind === "LINE_COMMENT" || hadBreak ? hardline : spaceText;
  }

  if (previous.node?.kind === "Decorator") return hardline;
  if (style.lineBreaks === "preserve" && hadBreak) return hardline;

  const left = previous.text;
  const right = current.text;

  // Inside type arguments every angle bracket glues (GRAMMAR §9.2):
  // `Map<string, int>`, never `Map < string, int >`.
  if (owner === "TypeArguments") {
    if (right === "<" || right === ">" || right === "," || left === "<") return emptyText;
    if (left === ",") return style.spacing.comma === "compact" ? emptyText : spaceText;
    return spaceText;
  }

  if ((left === "<" && right === "<") || (left === ">" && right === ">")) {
    return emptyText;
  }

  if (PREFIX_SIGNS.has(left) && (!beforePrevious || PREFIX_CONTEXTS.has(beforePrevious.text))) {
    return text((left === "+" || left === "-") && left === right ? " " : "");
  }

  if (left === ",") {
    return style.spacing.comma === "compact" ? emptyText : spaceText;
  }
  if (left === "&&" || left === "||") {
    return style.spacing.operators === "compact" ? softline : line;
  }

  // spacing.assignment governs plain `=`/`:=` only; compound assignments
  // follow spacing.operators (v1 contract, style-parity pinned).
  const isAssignment = ASSIGN_SIGNS.has(left) || ASSIGN_SIGNS.has(right);
  const isOperator = BINARY_OPERATORS.has(left) || BINARY_OPERATORS.has(right) ||
    ASSIGNMENT_OPERATORS.has(left) || ASSIGNMENT_OPERATORS.has(right);
  if (isOperator) {
    const spacing = isAssignment && style.spacing.assignment !== "inherit"
      ? style.spacing.assignment
      : style.spacing.operators;
    const mandatory = INFIX_WORDS.has(left) || INFIX_WORDS.has(right) ||
      ((left === "+" || left === "-") && left === right);
    return text(spacing === "compact" && !mandatory ? "" : " ");
  }

  if (current.node && BLOCK_KINDS.has(current.node.kind)) return spaceText;

  if (current.node?.kind === "Parenthesized") {
    // GRAMMAR §8.5: typeof attaches to '(' with no space.
    if (left === "typeof") return emptyText;
    return PAREN_LEFT_SIGNS.has(left) ? emptyText : spaceText;
  }

  // FuncType is a type, not a call group: `callback func(...)`,
  // `Name: func(...)` take a space before it, never a glue.
  if (current.node && GROUP_KINDS.has(current.node.kind) &&
      current.node.kind !== "Decorator" && current.node.kind !== "FuncType" &&
      !GROUP_LEFT_EXCLUSIONS.has(left)) {
    return emptyText;
  }

  if (right === "," || right === ";" || right === "." || right === ":" ||
      right === ")" || right === "]" || right === "}") {
    return emptyText;
  }
  if (left === "." || left === "(" || left === "[" || left === "!") return emptyText;
  if (left === "++" || left === "--" || right === "++" || right === "--") return emptyText;

  return spaceText;
}
