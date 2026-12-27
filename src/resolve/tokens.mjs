/**
 * @fileoverview Shared token-span helpers for resolve/symbols/graphify.
 *
 * v1 repeated token slicing in extractor, indexer, lint and graphify;
 * v2 funnels it here. All helpers are pure binary searches over the
 * lexer's lossless token array (sorted by start offset).
 */

/** Token kinds that are comments (line and block). */
export const COMMENT_KINDS = new Set(["LINE_COMMENT", "COMMENT"]);

/**
 * First index whose token start is >= offset.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} offset
 * @returns {number}
 */
export function firstTokenIndexAtOrAfter(tokens, offset) {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (tokens[mid].start < offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Tokens fully inside [start, end]. With syntaxOnly (default), trivia
 * whitespace/newlines are dropped but comments/errors are excluded too —
 * comment-aware callers pass syntaxOnly=false and filter kinds.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} start @param {number} end
 * @param {boolean} [syntaxOnly]
 * @returns {import("../lex/tokens.mjs").Token[]}
 */
export function tokensInSpan(tokens, start, end, syntaxOnly = true) {
  const out = [];
  for (let i = firstTokenIndexAtOrAfter(tokens, start); i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.start > end) break;
    if (token.end <= end && (!syntaxOnly || token.channel === "syntax")) out.push(token);
  }
  return out;
}

/**
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} offset
 * @returns {import("../lex/tokens.mjs").Token | null} First syntax token starting at/after offset.
 */
export function firstSyntaxTokenAtOrAfter(tokens, offset) {
  for (let i = firstTokenIndexAtOrAfter(tokens, offset); i < tokens.length; i += 1) {
    if (tokens[i].channel === "syntax") return tokens[i];
  }
  return null;
}

/**
 * Join token texts into a compact source-like string (`entity<Player>, x int`).
 * Behaviour ported from v1 extractor (spacing around commas/brackets is
 * canonical regardless of original spacing).
 * @param {readonly { text: string }[]} tokens
 * @returns {string}
 */
export function formatTokenSequence(tokens) {
  if (!tokens || tokens.length === 0) return "";
  let result = "";
  for (let i = 0; i < tokens.length; i += 1) {
    const text = tokens[i].text;
    const prev = tokens[i - 1]?.text;
    if (i === 0) {
      result += text;
    } else if (text === "," || text === ";" || text === ")" || text === "]" || text === ">") {
      result += text;
    } else if (text === "<" || (text === "[" && prev !== "]")) {
      result += text;
    } else if (text === "}" && prev === "{") {
      result += text;
    } else if (prev === "<" || prev === "(" || prev === "[" || prev === ",") {
      result += (prev === "," ? " " : "") + text;
    } else {
      result += " " + text;
    }
  }
  return result;
}

/**
 * Clean raw comment token text into a readable documentation string.
 * @param {string} raw
 * @returns {string}
 */
export function formatDocComment(raw) {
  if (!raw) return "";
  const cleaned = [];
  for (let line of raw.split(/\r\n|\r|\n/)) {
    line = line.trim();
    if (line.startsWith("/**")) line = line.slice(3).trim();
    else if (line.startsWith("/*")) line = line.slice(2).trim();
    if (line.endsWith("*/")) line = line.slice(0, -2).trim();
    if (line.startsWith("*")) line = line.slice(1).trim();
    else if (line.startsWith("//")) line = line.slice(2).trim();
    if (line.length > 0) cleaned.push(line);
  }
  return cleaned.join("\n");
}

/**
 * Collect immediately-preceding doc comments for a node starting at
 * `startOffset`: comments separated by at most one blank line attach.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} startOffset
 * @returns {string | undefined}
 */
export function findDocComment(tokens, startOffset) {
  let index = firstTokenIndexAtOrAfter(tokens, startOffset);
  const parts = [];
  let newlineCount = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    if (token.kind === "WS") continue;
    if (token.kind === "NEWLINE") {
      newlineCount += 1;
      if (newlineCount > 2) break;
      continue;
    }
    if (COMMENT_KINDS.has(token.kind)) {
      parts.unshift(token.text);
      newlineCount = 0;
    } else {
      break;
    }
  }
  void index;
  if (parts.length === 0) return undefined;
  return parts.map(formatDocComment).filter(Boolean).join("\n\n");
}

/**
 * @param {import("../lex/tokens.mjs").Token} startToken
 * @param {import("../lex/tokens.mjs").Token} [endToken]
 * @returns {{ start: number, end: number, line: number, column: number, endLine: number, endColumn: number }}
 */
export function makeRange(startToken, endToken = startToken) {
  return {
    start: startToken.start,
    end: endToken.end,
    line: startToken.line,
    column: startToken.column,
    endLine: endToken.endLine,
    endColumn: endToken.endColumn,
  };
}
