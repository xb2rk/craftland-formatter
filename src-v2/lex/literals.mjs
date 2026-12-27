/**
 * @fileoverview Literal scanners, one function per literal family.
 *
 * Rules follow GRAMMAR §2.8–§2.13 and were corrected against the 1.12.0
 * oracle where v1 lagged it: identifiers are Unicode (scanner side),
 * hex floats report FLOAT_LIT, and decimal/float literals may carry an
 * imaginary `i` suffix (IMAGINARY_LIT). Underscores are accepted between
 * digits (and after the first digit) exactly as the oracle spells them.
 */

import { SCANNER_KINDS } from "./tokens.mjs";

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
 * Scan a numeric literal starting at an ASCII digit or at `.` followed by
 * a digit. Returns null when the caller should not treat this as a number.
 * @param {string} source
 * @param {number} start
 * @returns {{ end: number, kind: string } | null}
 */
export function scanNumber(source, start) {
  const at = (index) => source[index] ?? "";

  // Radix-prefixed integer/float families: 0x…, 0b…, 0o….
  if (source[start] === "0") {
    const marker = source[start + 1];
    if (marker === "x" || marker === "X") return scanHex(source, start, at);
    if (marker === "b" || marker === "B") return scanRadix(source, start, at, isBinaryDigit, SCANNER_KINDS.Binary);
    if (marker === "o" || marker === "O") return scanRadix(source, start, at, isOctalDigit, SCANNER_KINDS.Octal);
  }

  let end = start;
  let sawDot = false;
  let sawExponent = false;

  if (at(end) === ".") {
    sawDot = true;
    end += 1;
    while (isDecimalDigit(at(end)) || at(end) === "_") end += 1;
  } else {
    while (isDecimalDigit(at(end)) || at(end) === "_") end += 1;
    if (at(end) === ".") {
      sawDot = true;
      end += 1;
      while (isDecimalDigit(at(end)) || at(end) === "_") end += 1;
    }
  }

  if (at(end) === "e" || at(end) === "E") {
    let next = end + 1;
    if (at(next) === "+" || at(next) === "-") next += 1;
    if (isDecimalDigit(at(next))) {
      sawExponent = true;
      end = next;
      while (isDecimalDigit(at(end)) || at(end) === "_") end += 1;
    }
  }

  const spelling = source.slice(start, end);
  if (at(end) === "i") {
    return { end: end + 1, kind: SCANNER_KINDS.Imaginary };
  }
  if (!sawDot && !sawExponent && /^0[0-7_]+$/.test(spelling)) {
    return { end, kind: SCANNER_KINDS.Octal };
  }
  return { end, kind: sawDot || sawExponent ? SCANNER_KINDS.Float : SCANNER_KINDS.Decimal };
}

/**
 * Scan `0x…` with optional hex fraction and `p` exponent.
 * A bare `0x` with no hex digit scans as the decimal literal `0`.
 * @param {string} source @param {number} start @param {(i: number) => string} at
 * @returns {{ end: number, kind: string }}
 */
function scanHex(source, start, at) {
  let end = start + 2;
  if (!isHexDigit(at(end))) {
    return { end: start + 1, kind: SCANNER_KINDS.Decimal };
  }
  while (isHexDigit(at(end)) || at(end) === "_") end += 1;

  let isFloat = false;
  if (at(end) === ".") {
    isFloat = true;
    end += 1;
    while (isHexDigit(at(end)) || at(end) === "_") end += 1;
  }
  if (at(end) === "p" || at(end) === "P") {
    let next = end + 1;
    if (at(next) === "+" || at(next) === "-") next += 1;
    if (isDecimalDigit(at(next))) {
      isFloat = true;
      end = next;
      while (isDecimalDigit(at(end)) || at(end) === "_") end += 1;
    }
  }
  return { end, kind: isFloat ? SCANNER_KINDS.Float : SCANNER_KINDS.Hex };
}

/**
 * Scan `0b…` / `0o…`. A marker with no valid digit scans as decimal `0`.
 * @param {string} source @param {number} start
 * @param {(i: number) => string} at @param {(ch: string) => boolean} isDigitForRadix
 * @param {string} kind
 * @returns {{ end: number, kind: string }}
 */
function scanRadix(source, start, at, isDigitForRadix, kind) {
  let end = start + 2;
  if (!isDigitForRadix(at(end))) {
    return { end: start + 1, kind: SCANNER_KINDS.Decimal };
  }
  while (isDigitForRadix(at(end)) || at(end) === "_") end += 1;
  return { end, kind };
}

/**
 * Find the end of a single- or double-quoted literal. Escaped characters
 * never close the literal; an unescaped line break ends the scan unclosed
 * (the break itself is not consumed, matching oracle recovery).
 * @param {string} source @param {number} start @param {string} quote
 * @returns {{ end: number, closed: boolean }}
 */
export function scanQuotedEnd(source, start, quote) {
  let end = start + 1;
  while (end < source.length) {
    const ch = source[end];
    if (ch === "\\") {
      end += Math.min(2, source.length - end);
      continue;
    }
    if (ch === quote) return { end: end + 1, closed: true };
    if (ch === "\n" || ch === "\r") break;
    end += 1;
  }
  return { end, closed: false };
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
