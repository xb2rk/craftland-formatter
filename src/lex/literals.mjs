/**
 * @fileoverview Literal scanners, one function per literal family.
 *
 * Number scanning follows GRAMMAR §2.8–§2.10 with ANTLR longest-match
 * semantics verified against the 1.12.0 oracle: candidates (decimal,
 * legacy octal, float, imaginary, radix-prefixed) compete by length.
 * Notable oracle facts baked in here: a leading zero starts an octal run
 * only over [0-7] digits (`08` lexes as DECIMAL `0` + DECIMAL `8`), a hex
 * float requires a `p` exponent (`0x1.8` is HEX_LIT `0x1` + FLOAT `.8`),
 * and any numeric literal may take an imaginary `i` suffix.
 */

import { isLineBreakChar } from "../core/chars.mjs";
import { SCANNER_KINDS } from "./tokens.mjs";

/** Length of one escape sequence (`\` + escaped char) inside quoted literals. */
const ESCAPE_SEQUENCE_LENGTH = 2;

/** @param {string} ch @returns {boolean} */
const isDecimalDigit = (ch) => ch >= "0" && ch <= "9";
/** @param {string} ch @returns {boolean} */
const isHexDigit = (ch) =>
  isDecimalDigit(ch) || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
/** @param {string} ch @returns {boolean} */
const isBinaryDigit = (ch) => ch === "0" || ch === "1";
/** @param {string} ch @returns {boolean} */
const isOctalDigit = (ch) => ch >= "0" && ch <= "7";

/**
 * Scan a strict digit run: digit (underscore? digit)* (GRAMMAR §2.8).
 * Assumes the caller verified the first character is a digit.
 * @param {string} source @param {number} start
 * @param {(ch: string) => boolean} isDigit
 * @returns {number} End offset.
 */
function scanDigitRun(source, start, isDigit) {
  let end = start + 1;
  for (;;) {
    if (isDigit(source[end] ?? "")) {
      end += 1;
    } else if (source[end] === "_" && isDigit(source[end + 1] ?? "")) {
      end += 2;
    } else {
      return end;
    }
  }
}

/**
 * Scan a loose hex run: [0-9a-fA-F_]+ (the oracle allows `_` right after
 * `0x`, e.g. `0x_1` is one HEX_LIT).
 * @param {string} source @param {number} start
 * @returns {number} End offset.
 */
function scanHexRun(source, start) {
  let end = start;
  while (isHexDigit(source[end] ?? "") || source[end] === "_") end += 1;
  return end;
}

/**
 * Scan a decimal exponent tail `[eE][+-]?Digits` at end.
 * @param {string} source @param {number} end
 * @returns {number} End after the exponent, or the unchanged end when absent/malformed.
 */
function scanDecimalExponent(source, end) {
  if (source[end] !== "e" && source[end] !== "E") return end;
  let next = end + 1;
  if (source[next] === "+" || source[next] === "-") next += 1;
  if (!isDecimalDigit(source[next] ?? "")) return end;
  return scanDigitRun(source, next, isDecimalDigit);
}

/**
 * Scan a hex `p` exponent tail `[pP][+-]?Digits` at end.
 * @param {string} source @param {number} end
 * @returns {number} End after the exponent, or the unchanged end when absent/malformed.
 */
function scanHexExponent(source, end) {
  if (source[end] !== "p" && source[end] !== "P") return end;
  let next = end + 1;
  if (source[next] === "+" || source[next] === "-") next += 1;
  if (!isDecimalDigit(source[next] ?? "")) return end;
  return scanDigitRun(source, next, isDecimalDigit);
}

/**
 * @typedef {{ end: number, kind: string, priority: number }} NumCandidate
 * Lower priority number wins ties (ANTLR rule order approximation).
 */

/**
 * @param {NumCandidate[]} candidates @param {NumCandidate} candidate
 */
function consider(candidates, candidate) {
  if (candidate && candidate.end > 0) candidates.push(candidate);
}

/**
 * Pick the longest candidate; on equal length the lowest priority wins.
 * @param {NumCandidate[]} candidates
 * @returns {NumCandidate}
 */
function longest(candidates) {
  let best = candidates[0];
  for (const candidate of candidates.slice(1)) {
    if (candidate.end > best.end || (candidate.end === best.end && candidate.priority < best.priority)) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Scan a numeric literal starting at an ASCII digit or at `.` followed by
 * a digit, applying longest-match among the literal families.
 * @param {string} source
 * @param {number} start
 * @returns {{ end: number, kind: string } | null}
 */
export function scanNumber(source, start) {
  const at = (index) => source[index] ?? "";

  // Radix-prefixed families first; a marker without a valid digit run
  // falls through to the decimal scan (which yields DECIMAL `0`).
  if (source[start] === "0" && (at(start + 1) === "x" || at(start + 1) === "X")) {
    const hex = scanHexFamily(source, start);
    if (hex) return hex;
  }
  if (source[start] === "0" && (at(start + 1) === "b" || at(start + 1) === "B")) {
    const radix = scanRadixFamily(source, start, isBinaryDigit, SCANNER_KINDS.Binary);
    if (radix) return radix;
  }
  if (source[start] === "0" && (at(start + 1) === "o" || at(start + 1) === "O")) {
    const radix = scanRadixFamily(source, start, isOctalDigit, SCANNER_KINDS.Octal);
    if (radix) return radix;
  }

  return scanDecimalFamily(source, start);
}

/**
 * Candidates for `0x…`: HEX_LIT, hex FLOAT_LIT (only with a valid `p`
 * exponent), and imaginary forms of both. Null when no hex digit/`_`
 * follows the marker.
 * @param {string} source @param {number} start
 * @returns {{ end: number, kind: string } | null}
 */
function scanHexFamily(source, start) {
  const intEnd = scanHexRun(source, start + 2);
  if (intEnd === start + 2) return null;

  /** @type {NumCandidate[]} */
  const candidates = [{ end: intEnd, kind: SCANNER_KINDS.Hex, priority: 3 }];

  let floatEnd = intEnd;
  if (source[floatEnd] === ".") {
    const fracEnd = scanHexRun(source, floatEnd + 1);
    if (fracEnd > floatEnd + 1) floatEnd = fracEnd;
  }
  const expEnd = scanHexExponent(source, floatEnd);
  if (expEnd > floatEnd) {
    candidates.push({ end: expEnd, kind: SCANNER_KINDS.Float, priority: 1 });
  }

  const base = longest(candidates);
  if (source[base.end] === "i") {
    return { end: base.end + 1, kind: SCANNER_KINDS.Imaginary };
  }
  return { end: base.end, kind: base.kind };
}

/**
 * Candidates for `0b…`/`0o…`: the radix literal plus its imaginary form.
 * Null when no valid digit follows the marker.
 * @param {string} source @param {number} start
 * @param {(ch: string) => boolean} isDigitForRadix @param {string} kind
 * @returns {{ end: number, kind: string } | null}
 */
function scanRadixFamily(source, start, isDigitForRadix, kind) {
  if (!isDigitForRadix(source[start + 2] ?? "")) return null;
  const end = scanDigitRun(source, start + 2, isDigitForRadix);
  if (source[end] === "i") return { end: end + 1, kind: SCANNER_KINDS.Imaginary };
  return { end, kind };
}

/**
 * Candidates for decimal/octal/float/imaginary starting at a digit or
 * at `.` (leading-dot float). Longest match wins; ties favour float and
 * imaginary over octal over decimal (single `0` is DECIMAL, `0` followed
 * by octal digits is OCTAL — oracle `08` splits as `0` + `8`).
 * @param {string} source @param {number} start
 * @returns {{ end: number, kind: string }}
 */
function scanDecimalFamily(source, start) {
  const at = (index) => source[index] ?? "";
  /** @type {NumCandidate[]} */
  const candidates = [];

  let intEnd = start;
  if (at(start) !== ".") {
    intEnd = scanDigitRun(source, start, isDecimalDigit);
    if (at(start) === "0") {
      // Single `0` is DECIMAL (oracle wins the tie); a longer octal run
      // wins by length when octal digits or `_`+digit follow.
      consider(candidates, { end: start + 1, kind: SCANNER_KINDS.Decimal, priority: 2 });
      const octalEnd = scanDigitRun(source, start, isOctalDigit);
      consider(candidates, { end: octalEnd, kind: SCANNER_KINDS.Octal, priority: 3 });
    } else {
      consider(candidates, { end: intEnd, kind: SCANNER_KINDS.Decimal, priority: 3 });
    }
  }

  let floatEnd = intEnd;
  let sawDot = false;
  if (at(floatEnd) === ".") {
    sawDot = true;
    floatEnd += 1;
    if (isDecimalDigit(at(floatEnd))) {
      floatEnd = scanDigitRun(source, floatEnd, isDecimalDigit);
    }
  }
  const expEnd = scanDecimalExponent(source, floatEnd);
  if (sawDot || expEnd > floatEnd) {
    consider(candidates, { end: expEnd, kind: SCANNER_KINDS.Float, priority: 1 });
    floatEnd = expEnd;
  }

  const base = longest(candidates);
  if (source[base.end] === "i") {
    return { end: base.end + 1, kind: SCANNER_KINDS.Imaginary };
  }
  return { end: base.end, kind: base.kind };
}

/**
 * Find the end of a single- or double-quoted literal. Escaped characters
 * never close the literal.
 *
 * Raw line breaks are consumed when a matching closing quote exists later in
 * the source (matches pinned Craftland extension parser behavior for multiline
 * quoted strings). If no closing quote exists ahead, break at the line break
 * for recovery (keeps the newline as trivia, matching legacy lexer recovery).
 * @param {string} source @param {number} start @param {string} quote
 * @returns {{ end: number, closed: boolean }}
 */
export function scanQuotedEnd(source, start, quote) {
  let end = start + 1;
  while (end < source.length) {
    const ch = source[end];
    if (ch === "\\") {
      end += Math.min(ESCAPE_SEQUENCE_LENGTH, source.length - end);
      continue;
    }
    if (ch === quote) return { end: end + 1, closed: true };
    if (isLineBreakChar(ch)) {
      if (hasClosingQuoteAhead(source, end, quote)) {
        end += 1;
        continue;
      }
      break;
    }
    end += 1;
  }
  return { end, closed: false };
}

/**
 * Heuristic lookahead: is there an unescaped closing quote before EOF?
 * Used only for recovery decision at raw newlines.
 * @param {string} source @param {number} start @param {string} quote
 */
function hasClosingQuoteAhead(source, start, quote) {
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\") { i += Math.min(ESCAPE_SEQUENCE_LENGTH - 1, source.length - 1 - i); continue; }
    if (ch === quote) return true;
  }
  return false;
}

/**
 * Scan a color hex literal body; caller guarantees `#` + hex digit at start.
 * @param {string} source @param {number} start Offset of `#`.
 * @returns {number} End offset (exclusive).
 */
export function scanColorHexEnd(source, start) {
  let end = start + 1;
  while (end < source.length && isHexDigit(source[end])) end += 1;
  return end;
}

/**
 * @param {string} ch Single code unit or empty string.
 * @returns {boolean} True when ch is an ASCII hex digit (color/# gate).
 */
export function isAsciiHexDigit(ch) {
  return isHexDigit(ch);
}
