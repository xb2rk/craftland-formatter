/**
 * @fileoverview Deterministic unified diff + line-hunk computation.
 *
 * `unifiedDiff` produces one Git-style hunk (3 context lines) from the
 * common prefix/suffix trim. `computeLineHunks` uses Myers' algorithm
 * on the changed middle slice to emit surgical replacement hunks for
 * range formatting, comparing line content ignoring EOL differences.
 */

import { CR, CRLF, LF } from "../core/chars.mjs";

/**
 * @typedef {{ text: string, ending: string }} SourceLine
 * @typedef {{ oldStartLine: number, oldLineCount: number, newStartLine: number,
 *             newLineCount: number, newText: string, oldText: string }} LineHunk
 */

const CONTEXT_LINE_COUNT = 3;
const ANSI_RESET = "\x1b[0m";
const ANSI_BOLD = "\x1b[1m";
const ANSI_RED = "\x1b[31m";
const ANSI_GREEN = "\x1b[32m";
const ANSI_CYAN = "\x1b[36m";

/** @param {string} source @returns {SourceLine[]} */
function linesOf(source) {
  const lines = [];
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] !== LF && source[index] !== CR) continue;
    const ending = source[index] === CR && source[index + 1] === LF ? CRLF : source[index];
    lines.push({ text: source.slice(start, index), ending });
    index += ending.length - 1;
    start = index + 1;
  }
  if (start < source.length) lines.push({ text: source.slice(start), ending: "" });
  return lines;
}

/** @param {SourceLine} a @param {SourceLine} b */
const sameLine = (a, b) => a.text === b.text && a.ending === b.ending;
/** @param {SourceLine} a @param {SourceLine} b */
const sameLineContent = (a, b) => a.text === b.text;

/**
 * @param {" " | "-" | "+"} prefix @param {SourceLine} line @param {boolean} [useColor]
 * @returns {string}
 */
function renderLine(prefix, line, useColor = false) {
  const visibleReturn = line.ending.startsWith(CR) ? CR : "";
  const missingNewline = line.ending ? "" : "\\ No newline at end of file\n";
  const raw = `${prefix}${line.text}${visibleReturn}\n${missingNewline}`;
  if (!useColor) return raw;
  if (prefix === "-") return `${ANSI_RED}${raw}${ANSI_RESET}`;
  if (prefix === "+") return `${ANSI_GREEN}${raw}${ANSI_RESET}`;
  return raw;
}

/**
 * @param {string} before @param {string} after @param {string} path
 * @param {{ color?: boolean }} [options]
 * @returns {string}
 */
export function unifiedDiff(before, after, path, options = {}) {
  if (before === after) return "";
  const useColor = options.color ?? false;
  const oldLines = linesOf(before);
  const newLines = linesOf(after);

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && sameLine(oldLines[prefix], newLines[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix &&
         sameLine(oldLines[oldLines.length - suffix - 1], newLines[newLines.length - suffix - 1])) {
    suffix += 1;
  }

  const contextBefore = Math.max(0, prefix - CONTEXT_LINE_COUNT);
  const oldChangedEnd = oldLines.length - suffix;
  const newChangedEnd = newLines.length - suffix;
  const contextAfter = Math.min(CONTEXT_LINE_COUNT, suffix);
  const oldEnd = oldChangedEnd + contextAfter;
  const newEnd = newChangedEnd + contextAfter;

  const headerOld = `--- a/${path}\n`;
  const headerNew = `+++ b/${path}\n`;
  const hunkRange = `@@ -${contextBefore + 1},${oldEnd - contextBefore} +${contextBefore + 1},${newEnd - contextBefore} @@\n`;

  const output = [
    useColor ? `${ANSI_BOLD}${headerOld}${ANSI_RESET}` : headerOld,
    useColor ? `${ANSI_BOLD}${headerNew}${ANSI_RESET}` : headerNew,
    useColor ? `${ANSI_CYAN}${hunkRange}${ANSI_RESET}` : hunkRange,
  ];
  for (let index = contextBefore; index < prefix; index += 1) {
    output.push(renderLine(" ", oldLines[index], useColor));
  }
  for (let index = prefix; index < oldChangedEnd; index += 1) {
    output.push(renderLine("-", oldLines[index], useColor));
  }
  for (let index = prefix; index < newChangedEnd; index += 1) {
    output.push(renderLine("+", newLines[index], useColor));
  }
  for (let index = 0; index < contextAfter; index += 1) {
    output.push(renderLine(" ", oldLines[oldChangedEnd + index], useColor));
  }
  return output.join("");
}

/** Myers O(ND) matching pairs over content-equal lines. */
function myersMatches(a, b) {
  const N = a.length;
  const M = b.length;
  const max = N + M;
  if (max === 0) return [];
  const offset = max;
  const v = new Int32Array(2 * max + 1).fill(-1);
  const trace = [];
  v[offset + 1] = 0;

  for (let d = 0; d <= max; d += 1) {
    trace.push(new Int32Array(v));
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < N && y < M && sameLineContent(a[x], b[y])) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= N && y >= M) return backtrackMyers(trace, a, b, d, k, offset);
    }
  }
  return [];
}

function backtrackMyers(trace, a, b, d, k, offset) {
  let x = a.length;
  let y = b.length;
  let currentK = k;
  const matches = [];
  for (let step = d; step > 0; step -= 1) {
    const v = trace[step];
    const prevK = (currentK === -step || (currentK !== step && v[offset + currentK - 1] < v[offset + currentK + 1]))
      ? currentK + 1
      : currentK - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      matches.unshift({ oldIndex: x, newIndex: y });
    }
    x = prevX;
    y = prevY;
    currentK = prevK;
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    matches.unshift({ oldIndex: x, newIndex: y });
  }
  return matches;
}

/**
 * @param {string} before @param {string} after
 * @returns {LineHunk[]}
 */
export function computeLineHunks(before, after) {
  if (before === after) return [];
  const oldLines = linesOf(before);
  const newLines = linesOf(after);
  const targetEnding = before.includes(CRLF) ? CRLF : LF;

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length &&
         sameLineContent(oldLines[prefix], newLines[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix &&
         sameLineContent(oldLines[oldLines.length - suffix - 1], newLines[newLines.length - suffix - 1])) {
    suffix += 1;
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);
  if (midOld.length === 0 && midNew.length === 0) return [];

  const matches = myersMatches(midOld, midNew);
  const hunks = [];
  let lastOld = 0;
  let lastNew = 0;

  const pushHunk = (oldFrom, oldTo, newFrom, newTo) => {
    const sliceOld = midOld.slice(oldFrom, oldTo);
    const sliceNew = midNew.slice(newFrom, newTo);
    hunks.push({
      oldStartLine: prefix + oldFrom,
      oldLineCount: sliceOld.length,
      newStartLine: prefix + newFrom,
      newLineCount: sliceNew.length,
      newText: sliceNew.map((item) => item.text + (item.ending ? targetEnding : "")).join(""),
      oldText: sliceOld.map((item) => item.text + item.ending).join(""),
    });
  };

  for (const match of matches) {
    if (lastOld < match.oldIndex || lastNew < match.newIndex) {
      pushHunk(lastOld, match.oldIndex, lastNew, match.newIndex);
    }
    lastOld = match.oldIndex + 1;
    lastNew = match.newIndex + 1;
  }
  if (lastOld < midOld.length || lastNew < midNew.length) {
    pushHunk(lastOld, midOld.length, lastNew, midNew.length);
  }
  return hunks;
}
