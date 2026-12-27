/**
 * @fileoverview Source text with offset ↔ line/column conversion.
 *
 * Invariant: offsets are JavaScript string indices (UTF-16 code units),
 * matching VSCode positions one-to-one. The pure core never converts to
 * bytes; encoding concerns belong to the service/host edge.
 *
 * @typedef {{ line: number, column: number }} LineCol 1-based line and column.
 */

import { CR, LF } from "./chars.mjs";

/** Immutable source text plus its line-start index. */
export class SourceText {
  /** @type {string} */
  #text;

  /** @type {readonly number[]} Offset of the first character of each line. */
  #lineStarts;

  /** @param {string} text */
  constructor(text) {
    if (typeof text !== "string") {
      throw new TypeError("SourceText requires a string");
    }
    this.#text = text;
    const starts = [0];
    for (let index = 0; index < text.length; index += 1) {
      const ch = text[index];
      if (ch === CR) {
        if (text[index + 1] === LF) index += 1;
        starts.push(index + 1);
      } else if (ch === LF) {
        starts.push(index + 1);
      }
    }
    this.#lineStarts = Object.freeze(starts);
  }

  /** @returns {string} */
  get text() {
    return this.#text;
  }

  /** @returns {number} Length in UTF-16 code units. */
  get length() {
    return this.#text.length;
  }

  /** @returns {number} Number of lines, including a trailing empty line after a final newline. */
  get lineCount() {
    return this.#lineStarts.length;
  }

  /**
   * @param {number} line 1-based line number.
   * @returns {number} Offset of the first character of the line.
   */
  lineStart(line) {
    if (!Number.isInteger(line) || line < 1 || line > this.lineCount) {
      throw new RangeError("Line out of range: " + line);
    }
    return this.#lineStarts[line - 1];
  }

  /**
   * @param {number} offset UTF-16 code-unit offset, clamped to the text.
   * @returns {LineCol}
   */
  offsetToLineCol(offset) {
    const clamped = Math.min(Math.max(Math.trunc(offset) || 0, 0), this.length);
    let low = 0;
    let high = this.#lineStarts.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high + 1) / 2);
      if (this.#lineStarts[mid] <= clamped) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: clamped - this.#lineStarts[low] + 1 };
  }

  /**
   * @param {number} line 1-based line number, clamped into range.
   * @param {number} column 1-based column, clamped into the line content.
   * @returns {number} UTF-16 code-unit offset.
   */
  lineColToOffset(line, column) {
    const clampedLine = Math.min(Math.max(Math.trunc(line) || 1, 1), this.lineCount);
    const start = this.#lineStarts[clampedLine - 1];
    const lineEnd = clampedLine < this.lineCount ? this.#lineStarts[clampedLine] : this.length;
    let contentEnd = start;
    while (contentEnd < lineEnd && this.#text[contentEnd] !== LF && this.#text[contentEnd] !== CR) {
      contentEnd += 1;
    }
    const clampedColumn = Math.max(Math.trunc(column) || 1, 1);
    return Math.min(start + clampedColumn - 1, contentEnd);
  }

  /**
   * Raw slice; offsets clamp like String.prototype.slice after clamping above.
   * @param {number} start
   * @param {number} end
   * @returns {string}
   */
  slice(start, end) {
    return this.#text.slice(start, end);
  }
}

/**
 * @param {string} text
 * @returns {SourceText}
 */
export function createSourceText(text) {
  return new SourceText(text);
}
