/**
 * @fileoverview Lossless FC scanner: tokens cover the entire input in order
 * and trivia (whitespace, newlines, comments) is preserved for the printer.
 *
 * Dispatch is one small function per lexical family (compiler-v2 lexer
 * style): BOM, whitespace, newlines, comments, raw/quoted strings, color
 * hex, numbers, identifiers/keywords, punctuation (longest match from the
 * generated lexicon), then a one-code-unit error token. Identifiers follow
 * GRAMMAR §2.7: Unicode letter or `_` start, letter/digit/`_` continue —
 * the 1.12.0 oracle lexes `café` as one IDENTIFIER. NBSP is not whitespace
 * (oracle rejects it), so it falls through to unexpected-character.
 */

import { BACKTICK, CR, DOUBLE_QUOTE, LF, SINGLE_QUOTE, UTF8_BOM, isLineBreakChar } from "../core/chars.mjs";
import { KEYWORDS, PUNCTUATION } from "./lexicon.generated.mjs";
import { isAsciiHexDigit, scanColorHexEnd, scanNumber, scanQuotedEnd } from "./literals.mjs";
import { DIAGNOSTIC_CODES, SCANNER_KINDS, TOKEN_CHANNELS } from "./tokens.mjs";

const Syntax = TOKEN_CHANNELS.Syntax;
const Trivia = TOKEN_CHANNELS.Trivia;

/** Punctuation spellings grouped by first character, longest first. */
const PUNCTUATION_BY_FIRST = new Map();
for (const entry of [...PUNCTUATION].sort((a, b) => b[0].length - a[0].length)) {
  const first = entry[0][0];
  const list = PUNCTUATION_BY_FIRST.get(first);
  if (list) list.push(entry);
  else PUNCTUATION_BY_FIRST.set(first, [entry]);
}

const IDENT_START = /[\p{L}_]/u;
const IDENT_CONTINUE = /[\p{L}\p{N}_]/u;
const INLINE_WHITESPACE = /[ \t\f\v]/;

/**
 * @param {string} source @param {number} index
 * @returns {string | null} The full code point at index, or null at end.
 */
function codePointCharAt(source, index) {
  const cp = source.codePointAt(index);
  return cp === undefined ? null : String.fromCodePoint(cp);
}

/**
 * Scan one FC source without normalizing EOL, comments or literal contents.
 * @param {string} source
 * @returns {import("./tokens.mjs").LexResult}
 */
export function lexSource(source) {
  if (typeof source !== "string") {
    throw new TypeError("FC source must be a string");
  }

  /** @type {import("./tokens.mjs").Token[]} */
  const tokens = [];
  /** @type {import("./tokens.mjs").LexDiagnostic[]} */
  const diagnostics = [];
  let offset = 0;
  let line = 1;
  let column = 0;

  /**
   * Emit the token spanning [offset, end) and advance line/column past it.
   * CRLF inside a token counts as one line break.
   * @param {string} kind @param {number} end
   * @param {import("./tokens.mjs").TokenChannel} channel
   */
  function emit(kind, end, channel) {
    const start = offset;
    const startLine = line;
    const startColumn = column;
    for (let at = start; at < end; at += 1) {
      const ch = source[at];
      if (ch === CR) {
        if (source[at + 1] === LF && at + 1 < end) at += 1;
        line += 1;
        column = 0;
      } else if (ch === LF) {
        line += 1;
        column = 0;
      } else {
        column += 1;
      }
    }
    tokens.push({
      kind,
      text: source.slice(start, end),
      start,
      end,
      line: startLine,
      column: startColumn,
      endLine: line,
      endColumn: column,
      channel,
    });
    offset = end;
  }

  /**
   * Record a diagnostic at the current token start and emit INVALID.
   * @param {string} code @param {string} message @param {number} end
   */
  function error(code, message, end) {
    diagnostics.push({
      phase: "lexer",
      code,
      message,
      start: offset,
      end,
      line,
      column,
    });
    emit(SCANNER_KINDS.Invalid, end, TOKEN_CHANNELS.Error);
  }

  function scanInlineWhitespace() {
    let end = offset + 1;
    while (end < source.length && INLINE_WHITESPACE.test(source[end])) end += 1;
    emit(SCANNER_KINDS.Whitespace, end, Trivia);
  }

  function scanNewline() {
    const crlf = source[offset] === CR && source[offset + 1] === LF;
    emit(SCANNER_KINDS.Newline, offset + (crlf ? 2 : 1), Trivia);
  }

  function scanLineComment() {
    let end = offset + 2;
    while (end < source.length && !isLineBreakChar(source[end])) end += 1;
    emit(SCANNER_KINDS.LineComment, end, Trivia);
  }

  function scanBlockComment() {
    const close = source.indexOf("*/", offset + 2);
    if (close < 0) {
      error(DIAGNOSTIC_CODES.UnterminatedComment, "Unterminated block comment", source.length);
    } else {
      emit(SCANNER_KINDS.BlockComment, close + 2, Trivia);
    }
  }

  function scanRawString() {
    const close = source.indexOf(BACKTICK, offset + 1);
    if (close < 0) {
      error(DIAGNOSTIC_CODES.UnterminatedRawString, "Unterminated raw string", source.length);
    } else {
      emit(SCANNER_KINDS.RawString, close + 1, Syntax);
    }
  }

  function scanQuoted() {
    const quote = source[offset];
    const { end, closed } = scanQuotedEnd(source, offset, quote);
    if (!closed) {
      error(DIAGNOSTIC_CODES.UnterminatedString, "Unterminated quoted literal", end);
      return;
    }
    if (quote === SINGLE_QUOTE) {
      // Oracle RUNE_LIT is exactly one character or one escape sequence;
      // '' and 'ab' are lexer errors there (GRAMMAR §2.12).
      const content = source.slice(offset + 1, end - 1);
      const valid = content.startsWith("\\") ? content.length === 2 : [...content].length === 1;
      if (!valid) {
        error(DIAGNOSTIC_CODES.InvalidRuneLiteral, "Invalid rune literal", end);
        return;
      }
      emit(SCANNER_KINDS.Rune, end, Syntax);
      return;
    }
    emit(SCANNER_KINDS.InterpretedString, end, Syntax);
  }

  function scanWord() {
    let end = offset;
    // ASCII fast path: identifiers are overwhelmingly ASCII, and a
    // per-char regex + codePointAt dominates lexing time otherwise.
    // Non-ASCII falls through to the Unicode code-point scan (§2.7).
    while (end < source.length) {
      const code = source.charCodeAt(end);
      if (code < 128) {
        const isWordChar =
          (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ||
          (code >= 48 && code <= 57) || code === 95;
        if (!isWordChar) break;
        end += 1;
      } else {
        const ch = codePointCharAt(source, end);
        if (ch === null || !IDENT_CONTINUE.test(ch)) break;
        end += ch.length;
      }
    }
    const spelling = source.slice(offset, end);
    emit(KEYWORDS[spelling] ?? SCANNER_KINDS.Identifier, end, Syntax);
  }

  function scanPunctuation() {
    const candidates = PUNCTUATION_BY_FIRST.get(source[offset]);
    if (!candidates) return false;
    const operator = candidates.find(([spelling]) => source.startsWith(spelling, offset));
    if (!operator) return false;
    emit(operator[1], offset + operator[0].length, Syntax);
    return true;
  }

  while (offset < source.length) {
    const char = source[offset];

    if (char === UTF8_BOM) {
      error(DIAGNOSTIC_CODES.UnexpectedBom, "UTF-8 BOM is not accepted by the FC grammar", offset + 1);
      continue;
    }
    if (INLINE_WHITESPACE.test(char)) {
      scanInlineWhitespace();
      continue;
    }
    if (isLineBreakChar(char)) {
      scanNewline();
      continue;
    }
    if (char === "/" && source[offset + 1] === "/") {
      scanLineComment();
      continue;
    }
    if (char === "/" && source[offset + 1] === "*") {
      scanBlockComment();
      continue;
    }
    if (char === BACKTICK) {
      scanRawString();
      continue;
    }
    if (char === DOUBLE_QUOTE || char === SINGLE_QUOTE) {
      scanQuoted();
      continue;
    }
    if (char === "#" && isAsciiHexDigit(source[offset + 1] ?? "")) {
      emit(SCANNER_KINDS.ColorHex, scanColorHexEnd(source, offset), Syntax);
      continue;
    }
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[offset + 1] ?? ""))) {
      const scanned = scanNumber(source, offset);
      if (scanned) {
        emit(scanned.kind, scanned.end, Syntax);
        continue;
      }
    }
    const first = codePointCharAt(source, offset);
    if (first !== null && IDENT_START.test(first)) {
      scanWord();
      continue;
    }
    if (scanPunctuation()) continue;
    error(
      DIAGNOSTIC_CODES.UnexpectedCharacter,
      "Unexpected character " + JSON.stringify(char),
      offset + 1,
    );
  }

  return { tokens, diagnostics };
}
