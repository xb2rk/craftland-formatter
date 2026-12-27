/**
 * @fileoverview Closed token vocabulary for the v2 lexer.
 *
 * Why a closed set: token kinds are part of the formatter's external
 * behaviour (printer spacing, oracle boundary comparisons), so they are
 * named constants here instead of bare strings scattered through scanners.
 * Keyword and punctuation spellings live in the evidence-pinned generated
 * lexicon (`lexicon.generated.mjs`); this module owns only the kinds the
 * scanner itself assigns plus the diagnostic codes it can raise. The
 * contract grows package by package: parser diagnostics join later phases.
 *
 * @typedef {"syntax" | "trivia" | "error"} TokenChannel
 * @typedef {{
 *   kind: string, text: string, start: number, end: number,
 *   line: number, column: number, endLine: number, endColumn: number,
 *   channel: TokenChannel
 * }} Token Line/column are 1-based line and 0-based column of the token start;
 *   offsets are UTF-16 code units (see core/source.mjs invariant).
 * @typedef {{
 *   phase: "lexer", code: string, message: string,
 *   start: number, end: number, line: number, column: number
 * }} LexDiagnostic
 * @typedef {{ tokens: Token[], diagnostics: LexDiagnostic[] }} LexResult
 */

/** Token channels, mirroring the oracle's hidden-channel split. */
export const TOKEN_CHANNELS = Object.freeze({
  Syntax: "syntax",
  Trivia: "trivia",
  Error: "error",
});

/** Token kinds assigned by the scanner itself (not from the lexicon). */
export const SCANNER_KINDS = Object.freeze({
  Whitespace: "WS",
  Newline: "NEWLINE",
  LineComment: "LINE_COMMENT",
  BlockComment: "COMMENT",
  Identifier: "IDENTIFIER",
  Invalid: "INVALID",
  InterpretedString: "INTERPRETED_STRING_LIT",
  RawString: "RAW_STRING_LIT",
  Rune: "RUNE_LIT",
  ColorHex: "COLOR_HEX_LIT",
  Decimal: "DECIMAL_LIT",
  Hex: "HEX_LIT",
  Float: "FLOAT_LIT",
  Binary: "BINARY_LIT",
  Octal: "OCTAL_LIT",
  Imaginary: "IMAGINARY_LIT",
});

/** Diagnostic codes the lexer can raise. */
export const DIAGNOSTIC_CODES = Object.freeze({
  UnexpectedBom: "unexpected-bom",
  UnterminatedComment: "unterminated-comment",
  UnterminatedRawString: "unterminated-raw-string",
  UnterminatedString: "unterminated-string",
  InvalidRuneLiteral: "invalid-rune-literal",
  UnexpectedCharacter: "unexpected-character",
});
