/**
 * @fileoverview Assemble internal formatter style from published options.
 *
 * `config/registry.mjs` is pure published data; turning leaves into the
 * printer's working style (indent unit string, resolved EOL, grouped
 * knobs) lives here in the format layer — the seam v1 called
 * `printerOptions`, rewritten clean.
 */

import { CRLF, LF, TAB } from "../core/chars.mjs";
import {
  ConfigError,
  defaultLeaves,
  optionLeaves,
  validateLeaf,
} from "../config/registry.mjs";

/**
 * @typedef {{
 *   printWidth: number, indentUnit: string, continuationIndent: number,
 *   alignment: { collections: boolean, enums: boolean, fields: boolean },
 *   imports: { sort: boolean },
 *   endOfLine: "lf" | "crlf" | "preserve", eol: string, finalNewline: boolean,
 *   lineBreaks: "canonical" | "preserve",
 *   wrap: { calls: string, parameters: string, collections: string, conditions: string },
 *   spacing: { operators: string, assignment: string, comma: string, brackets: string },
 *   blankLines: { maxConsecutive: number, afterImports: string, betweenMembers: string, betweenFunctions: string },
 *   syntax: { canonicalHeaders: string }
 * }} FormatStyle
 */

const FLAT_KEYS = new Set(Object.keys(defaultLeaves()));

/**
 * Merge user options (flat dotted leaves, or the nested public config
 * shape) over registry defaults into a validated internal style.
 * Invalid values raise ConfigError — a programming/config error, never a
 * silent fallback.
 * @param {Record<string, unknown>} [input]
 * @param {string} [source] Used only to resolve `endOfLine: "preserve"`.
 * @returns {FormatStyle}
 */
export function adaptOptions(input = {}, source = "") {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ConfigError("formatSource options must be an object");
  }
  const leaves = { ...defaultLeaves() };
  for (const [key, value] of Object.entries(input)) {
    if (FLAT_KEYS.has(key)) {
      leaves[key] = validateLeaf(key, value, "formatSource options");
    } else {
      // Nested group ({ wrap: { calls: "auto" } }) or a mixed bag: route
      // object values through the nested validator, scalars fail there.
      Object.assign(leaves, optionLeaves({ [key]: value }, "formatSource options"));
    }
  }

  let eol = LF;
  if (leaves.endOfLine === "crlf") eol = CRLF;
  else if (leaves.endOfLine === "preserve") {
    // Majority vote over the source's line breaks (v1 contract): a stray
    // CRLF inside a block comment or raw literal must not flip the file.
    const segments = source.split(CRLF);
    const crlfCount = segments.length - 1;
    let lfCount = 0;
    for (const segment of segments) lfCount += segment.split(LF).length - 1;
    eol = crlfCount > lfCount ? CRLF : LF;
  }

  return {
    printWidth: leaves.printWidth,
    indentUnit: leaves["indent.style"] === "tab" ? TAB : " ".repeat(leaves["indent.size"]),
    continuationIndent: leaves["indent.continuation"],
    alignment: {
      collections: leaves["alignment.collections"],
      enums: leaves["alignment.enums"],
      fields: leaves["alignment.fields"],
    },
    imports: { sort: leaves["imports.sort"] },
    endOfLine: leaves.endOfLine,
    eol,
    finalNewline: leaves.finalNewline,
    lineBreaks: leaves.lineBreaks,
    wrap: {
      calls: leaves["wrap.calls"],
      parameters: leaves["wrap.parameters"],
      collections: leaves["wrap.collections"],
      conditions: leaves["wrap.conditions"],
    },
    spacing: {
      operators: leaves["spacing.operators"],
      assignment: leaves["spacing.assignment"],
      comma: leaves["spacing.comma"],
      brackets: leaves["spacing.brackets"],
    },
    blankLines: {
      maxConsecutive: leaves["blankLines.maxConsecutive"],
      afterImports: leaves["blankLines.afterImports"],
      betweenMembers: leaves["blankLines.betweenMembers"],
      betweenFunctions: leaves["blankLines.betweenFunctions"],
    },
    syntax: { canonicalHeaders: leaves["syntax.canonicalHeaders"] },
  };
}
