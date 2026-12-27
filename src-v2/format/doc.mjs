/**
 * @fileoverview Immutable document IR shared by every v2 printer.
 *
 * A printer only builds Docs; layout decisions (fit or break) happen in
 * the renderer against `printWidth`. `line` is a space when flat and a
 * newline when broken, `softline` vanishes when flat, `hardline` always
 * breaks, and `verbatim` preserves protected source bytes exactly
 * (comments, multiline literals, pragma-ignored regions).
 *
 * @typedef {{ type: "text" | "verbatim", value: string, absolute?: boolean } |
 *   { type: "line" | "softline" | "hardline" } |
 *   { type: "concat", parts: readonly Doc[] } |
 *   { type: "group", contents: Doc, mode: "auto" | "always" | "never" } |
 *   { type: "indent", contents: Doc, levels: number } |
 *   { type: "ifBreak", broken: Doc, flat: Doc }} Doc
 */

/** @type {Doc} */
export const line = Object.freeze({ type: "line" });
/** @type {Doc} */
export const softline = Object.freeze({ type: "softline" });
/** @type {Doc} */
export const hardline = Object.freeze({ type: "hardline" });
/** @type {Doc} */
export const emptyText = Object.freeze({ type: "text", value: "" });
/** @type {Doc} */
export const spaceText = Object.freeze({ type: "text", value: " " });
/** @type {Doc} */
export const twoSpacesText = Object.freeze({ type: "text", value: "  " });

/**
 * @param {string} value
 * @returns {Doc}
 */
export function text(value) {
  if (value === "") return emptyText;
  if (value === " ") return spaceText;
  if (value === "  ") return twoSpacesText;
  return { type: "text", value };
}

/**
 * @param {string} value @param {boolean} [absolute]
 * @returns {Doc}
 */
export function verbatim(value, absolute = false) {
  return { type: "verbatim", value, absolute };
}

/** @param {...Doc} parts @returns {Doc} */
export function concat(...parts) {
  return { type: "concat", parts };
}

/**
 * @param {Doc} contents
 * @param {"auto" | "always" | "never"} [mode]
 * @returns {Doc}
 */
export function group(contents, mode = "auto") {
  return { type: "group", contents, mode };
}

/**
 * @param {Doc} contents @param {number} [levels]
 * @returns {Doc}
 */
export function indent(contents, levels = 1) {
  return { type: "indent", contents, levels };
}

/**
 * @param {Doc} broken @param {Doc} [flat]
 * @returns {Doc}
 */
export function ifBreak(broken, flat = emptyText) {
  return { type: "ifBreak", broken, flat };
}

import { LF, TAB, hasLineBreakInRange } from "../core/chars.mjs";

const MARK = /\p{Mark}/u;
const TAB_CODE = TAB.charCodeAt(0);
const SURROGATE_HIGH_MIN = 0xd800;
const SURROGATE_HIGH_MAX = 0xdbff;
const EMOJI_MIN = 0x1f300;
const EMOJI_MAX = 0x1faff;

/**
 * Display columns occupied by `value` starting at `start`, with tab stops
 * and zero-width combining marks. Wide ranges are approximated to the same
 * tables the v1 renderer used (CJK/Hangul/fullwidth = 2).
 * @param {string} value @param {number} [start] @param {number} [tabWidth]
 * @returns {number}
 */
export function columns(value, start = 0, tabWidth = 4) {
  let column = start;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      column += 1;
      continue;
    }
    if (code === TAB_CODE) {
      column += tabWidth - (column % tabWidth);
      continue;
    }
    if (code >= SURROGATE_HIGH_MIN && code <= SURROGATE_HIGH_MAX && i + 1 < value.length) {
      const point = value.codePointAt(i);
      column += point >= EMOJI_MIN && point <= EMOJI_MAX ? 2 : 1;
      i += 1;
      continue;
    }
    if (MARK.test(value[i])) continue;
    const wide = code >= 0x1100 && (
      code <= 0x115f || (code >= 0x2329 && code <= 0x232a) ||
      (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xffe6)
    );
    column += wide ? 2 : 1;
  }
  return column;
}

/**
 * Flat-mode width of a Doc without rendering it (alignment measurement).
 * Mirrors the renderer's fit computation: hardline/multiline-verbatim
 * make the width infinite so alignment never applies across breaks.
 * @param {Doc} doc
 * @returns {number}
 */
export function flatWidthOf(doc) {
  switch (doc.type) {
    case "text":
      return columns(doc.value);
    case "verbatim":
      return hasLineBreakInRange(doc.value, 0, doc.value.length) ? Infinity : columns(doc.value);
    case "line":
      return 1;
    case "softline":
      return 0;
    case "hardline":
      return Infinity;
    case "concat": {
      let width = 0;
      for (const part of doc.parts) width += flatWidthOf(part);
      return width;
    }
    case "group":
    case "indent":
      return flatWidthOf(doc.contents);
    case "ifBreak":
      return flatWidthOf(doc.flat);
    default:
      throw new TypeError("Unknown document node: " + doc.type);
  }
}

/**
 * Render a Doc at the given width. Groups measure their flat width
 * (cached per Doc object) and break only when they do not fit, unless
 * their mode forces flat/broken. An explicit hardline inside a group
 * forces every enclosing auto group to break (mode propagates via the
 * worklist: a nested "always" group stays broken under flat parents
 * because contents are still visited with their own mode decisions).
 * @param {Doc} root
 * @param {{ printWidth: number, indentUnit: string, eol: string }} options
 * @returns {string}
 */
export function render(root, options) {
  const { printWidth, indentUnit, eol } = options;
  const widthCache = new WeakMap();
  const output = [];
  let column = 0;
  let pendingIndent;

  const indentCache = new Map();
  const getIndent = (depth) => {
    let cached = indentCache.get(depth);
    if (cached === undefined) {
      cached = indentUnit.repeat(depth);
      indentCache.set(depth, cached);
    }
    return cached;
  };

  /** @param {Doc} doc @returns {number} */
  function flatWidth(doc) {
    const cached = widthCache.get(doc);
    if (cached !== undefined) return cached;
    let width;
    switch (doc.type) {
      case "text":
        width = columns(doc.value);
        break;
      case "verbatim":
        width = hasLineBreakInRange(doc.value, 0, doc.value.length) ? Infinity : columns(doc.value);
        break;
      case "line":
        width = 1;
        break;
      case "softline":
        width = 0;
        break;
      case "hardline":
        width = Infinity;
        break;
      case "concat": {
        width = 0;
        for (const part of doc.parts) width += flatWidth(part);
        break;
      }
      case "group":
      case "indent":
        width = flatWidth(doc.contents);
        break;
      case "ifBreak":
        width = flatWidth(doc.flat);
        break;
      default:
        throw new TypeError("Unknown document node: " + doc.type);
    }
    widthCache.set(doc, width);
    return width;
  }

  /** @param {string} value */
  function write(value) {
    if (!value) return;
    output.push(value);
    const nl = value.lastIndexOf(LF);
    column = nl >= 0 ? columns(value.slice(nl + 1)) : columns(value, column);
  }

  /** @param {string} value */
  function writeContent(value) {
    if (!value) return;
    if (pendingIndent !== undefined) {
      write(getIndent(pendingIndent));
      pendingIndent = undefined;
    }
    write(value);
  }

  const docs = [root];
  const modes = ["break"];
  const depths = [0];

  while (docs.length > 0) {
    const doc = docs.pop();
    const mode = modes.pop();
    const depth = depths.pop();
    switch (doc.type) {
      case "verbatim":
        if (doc.absolute) {
          pendingIndent = undefined;
          write(doc.value);
          break;
        }
        writeContent(doc.value);
        break;
      case "text":
        writeContent(doc.value);
        break;
      case "line":
      case "softline":
      case "hardline": {
        if (mode === "flat" && doc.type !== "hardline") {
          if (doc.type === "line") writeContent(" ");
        } else {
          write(eol);
          pendingIndent = depth;
        }
        break;
      }
      case "concat": {
        for (let i = doc.parts.length - 1; i >= 0; i -= 1) {
          docs.push(doc.parts[i]);
          modes.push(mode);
          depths.push(depth);
        }
        break;
      }
      case "indent":
        docs.push(doc.contents);
        modes.push(mode);
        depths.push(depth + doc.levels);
        break;
      case "group": {
        const effectiveColumn = pendingIndent === undefined
          ? column
          : columns(getIndent(pendingIndent), column);
        const nextMode = doc.mode === "always" ? "break" :
          mode === "flat" || doc.mode === "never" ? "flat" :
          flatWidth(doc.contents) <= printWidth - effectiveColumn ? "flat" : "break";
        docs.push(doc.contents);
        modes.push(nextMode);
        depths.push(depth);
        break;
      }
      case "ifBreak":
        docs.push(mode === "break" ? doc.broken : doc.flat);
        modes.push(mode);
        depths.push(depth);
        break;
      default:
        throw new TypeError("Unknown document node: " + doc.type);
    }
  }

  return output.join("");
}
