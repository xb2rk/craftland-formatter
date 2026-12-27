/**
 * @fileoverview Partition a node's span into printable parts.
 *
 * A part is a syntax/comment token, a child AST node, or a pragma-ignored
 * verbatim range. Whitespace/newline trivia is dropped — printers derive
 * breaks from offsets — but comment tokens stay as parts so attachment
 * decisions are made once, here and in `core.mjs` entries printing.
 *
 * @typedef {{
 *   type: "token" | "node" | "ignored",
 *   text: string, start: number, end: number,
 *   token?: import("../lex/tokens.mjs").Token,
 *   node?: import("../syntax/ast.mjs").SyntaxNode,
 *   absolute?: boolean
 * }} Part
 */

import { countLineBreaks } from "../core/chars.mjs";

export { hasLineBreakInRange } from "../core/chars.mjs";

import { COMMENT_KINDS } from "../resolve/tokens.mjs";

export { COMMENT_KINDS };

/** First index whose token end is > offset (tokens are sorted by start). */
function lowerBoundByEnd(tokens, offset) {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (tokens[mid].end <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Count blank lines strictly between two offsets: runs of 3+ line breaks
 * (i.e. 2+ empty lines) count their empty lines; a single break counts 0.
 * @param {string} source @param {number} from @param {number} to
 * @returns {number}
 */
export function countBlanksInRange(source, from, to) {
  const breaks = countLineBreaks(source, from, to);
  return breaks < 2 ? 0 : breaks - 1;
}

/**
 * Build the ordered parts covering [start,end) of a node: child nodes in
 * order, interleaved with the syntax/comment tokens between them, with
 * pragma-ignored ranges collapsed into single verbatim parts.
 * @param {string} source
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens All lexer tokens.
 * @param {readonly import("../syntax/ast.mjs").SyntaxNode[]} children Child nodes of the owner.
 * @param {number} start Inclusive range start.
 * @param {number} end Exclusive range end.
 * @param {readonly { start: number, end: number, absolute?: boolean }[]} [ignored]
 * @returns {Part[]}
 */
const NO_IGNORED = Object.freeze([]);

export function buildParts(source, tokens, children, start, end, ignored = []) {
  const parts = [];
  // Parser emits children in source order; only copy+sort on the rare
  // out-of-order case instead of allocating a sorted copy per node.
  let sortedChildren = children;
  for (let i = 1; i < children.length; i += 1) {
    if (children[i].start < children[i - 1].start) {
      sortedChildren = [...children].sort((a, b) => a.start - b.start);
      break;
    }
  }
  let childIndex = 0;
  let ignoredIndex = 0;
  const sortedIgnored = ignored.length === 0
    ? NO_IGNORED
    : [...ignored]
      .filter((range) => range.start >= start && range.end <= end)
      .sort((a, b) => a.start - b.start);

  // Token cursor: first token at or after `start` (binary search by end).
  let tokenIndex = lowerBoundByEnd(tokens, start);

  const isPrintable = (token) =>
    token.channel === "syntax" || token.channel === "error" || COMMENT_KINDS.has(token.kind);

  while (tokenIndex < tokens.length) {
    const token = tokens[tokenIndex];
    if (token.start >= end) break;

    while (childIndex < sortedChildren.length && sortedChildren[childIndex].end <= token.start) {
      childIndex += 1;
    }
    while (ignoredIndex < sortedIgnored.length && sortedIgnored[ignoredIndex].end <= token.start) {
      ignoredIndex += 1;
    }
    const child = sortedChildren[childIndex];
    const range = sortedIgnored[ignoredIndex];

    if (range && token.start >= range.start) {
      parts.push({
        type: "ignored",
        text: source.slice(range.start, range.end),
        start: range.start,
        end: range.end,
        absolute: range.absolute === true,
      });
      ignoredIndex += 1;
      tokenIndex = lowerBoundByEnd(tokens, range.end);
      while (childIndex < sortedChildren.length && sortedChildren[childIndex].end <= range.end) {
        childIndex += 1;
      }
      continue;
    }

    if (child && token.start >= child.start && token.start < child.end) {
      parts.push({ type: "node", node: child, text: source.slice(child.start, child.end), start: child.start, end: child.end });
      childIndex += 1;
      tokenIndex = lowerBoundByEnd(tokens, child.end);
      continue;
    }

    if (isPrintable(token)) {
      parts.push({ type: "token", token, text: token.text, start: token.start, end: token.end });
    }
    tokenIndex += 1;
  }

  return parts;
}

/**
 * First syntax-channel token with start >= offset.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} offset
 * @returns {import("../lex/tokens.mjs").Token | null}
 */
export function firstSyntaxTokenAtOrAfter(tokens, offset) {
  return tokens.find((token) => token.channel === "syntax" && token.start >= offset) ?? null;
}
