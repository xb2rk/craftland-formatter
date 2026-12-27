/**
 * @fileoverview Canonical import ordering (GRAMMAR §12.8), rewritten for
 * the v2 tree: library (reserved StdLibrary/EditorGenLib tail), then
 * Contracts, then project scripts by descending `..` depth, alphabetical
 * within groups. Attached leading/trailing comments travel with their
 * import; a detached banner comment aborts sorting entirely so nothing
 * is ever silently rearranged across a human boundary.
 */

import { LF, countLineBreaks } from "../core/chars.mjs";
import { COMMENT_KINDS } from "./parts.mjs";

export const IMPORT_GROUP = Object.freeze({ Library: 0, Contracts: 1, Scripts: 2 });

const RESERVED_ORDER = Object.freeze({ "stdlibrary.fcc": 1, "editorgenlib.fcc": 2 });

/** @param {string} path */
function classify(path) {
  if (!/^\.\.?\//.test(path)) return IMPORT_GROUP.Library;
  if (path.split("/").some((segment) => segment.toLowerCase() === "contracts")) {
    return IMPORT_GROUP.Contracts;
  }
  return IMPORT_GROUP.Scripts;
}

/** @param {string} path */
function parentDepth(path) {
  return path.match(/^(?:\.\.\/)+/)?.[0].length ?? 0;
}

/** @param {string} a @param {string} b */
function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * @param {{ path: string, group: number, order: number }} left
 * @param {{ path: string, group: number, order: number }} right
 */
function compareImports(left, right) {
  if (left.group !== right.group) return left.group - right.group;
  if (left.group === IMPORT_GROUP.Library) {
    const rank = (RESERVED_ORDER[left.path.toLowerCase()] ?? 0) -
      (RESERVED_ORDER[right.path.toLowerCase()] ?? 0);
    if (rank !== 0) return rank;
  } else if (left.group === IMPORT_GROUP.Scripts) {
    const depth = parentDepth(right.path) - parentDepth(left.path);
    if (depth !== 0) return depth;
  }
  const leftPath = left.path.replace(/^\.\//, "");
  const rightPath = right.path.replace(/^\.\//, "");
  return compareText(leftPath, rightPath) || left.order - right.order;
}

/**
 * @param {string} source
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {import("../syntax/ast.mjs").SyntaxNode} tree
 * @param {readonly { start: number, end: number }[]} ignored
 * @param {string} eol
 * @returns {string} Source with the header import block organized, or the
 *   original source when organizing is unsafe/no-op.
 */
export function organizeImports(source, tokens, tree, ignored, eol) {
  const imports = tree.children.filter((node) => node.kind === "Import");
  const lastImport = imports.at(-1);
  if (imports.length < 2 || (lastImport && ignored.some((range) => range.start < lastImport.end))) {
    return source;
  }

  // Comments are few: index them once instead of scanning all tokens
  // per import (imports × tokens was the quadratic hot spot here).
  const comments = tokens.filter((token) => COMMENT_KINDS.has(token.kind));
  const firstTokenAtOrAfter = (offset) => {
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (tokens[mid].start < offset) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const firstCommentAtOrAfter = (offset) => {
    let low = 0;
    let high = comments.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (comments[mid].start < offset) low = mid + 1;
      else high = mid;
    }
    return low;
  };

  const records = [];
  for (const [order, node] of imports.entries()) {
    let pathToken = null;
    for (let i = firstTokenAtOrAfter(node.start); i < tokens.length && tokens[i].start < node.end; i += 1) {
      if (tokens[i].kind === "INTERPRETED_STRING_LIT" || tokens[i].kind === "RAW_STRING_LIT") {
        pathToken = tokens[i];
        break;
      }
    }
    if (!pathToken) continue;
    const path = pathToken.text.slice(1, -1).replaceAll("\\", "/").replace(/\/+/g, "/");
    let start = node.start;
    let end = node.end;

    const previousEnd = records.at(-1)?.end ?? 0;
    for (let i = firstCommentAtOrAfter(start) - 1; i >= 0; i -= 1) {
      const token = comments[i];
      if (token.end > start || token.start < previousEnd) break;
      const gap = source.slice(token.end, start);
      const lineStart = source.lastIndexOf(LF, token.start - 1) + 1;
      const prefix = source.slice(lineStart, token.start);
      const newlineCount = countLineBreaks(gap, 0, gap.length);
      if (!/^[ \t]*$/.test(prefix) || !/^\s*$/.test(gap) || newlineCount > 1) break;
      start = token.start;
    }

    for (let i = firstCommentAtOrAfter(end); i < comments.length; i += 1) {
      const comment = comments[i];
      if (!/^[ \t]*$/.test(source.slice(end, comment.start))) break;
      end = comment.end;
    }

    records.push({ start, end, path, group: classify(path), order, text: source.slice(start, end) });
  }

  const hasDetachedBanner = records.some((record, index) =>
    index > 0 && /\S/.test(source.slice(records[index - 1].end, record.start)));
  if (hasDetachedBanner) return source;

  const sorted = [...records].sort(compareImports);
  const formatted = sorted.map((record, index) => {
    if (index === 0) return record.text;
    const separator = record.group !== sorted[index - 1].group ? eol.repeat(2) : eol;
    return separator + record.text;
  }).join("");

  return source.slice(0, records[0].start) + formatted + source.slice(records.at(-1).end);
}
