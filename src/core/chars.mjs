/**
 * @fileoverview Named character constants and line-break helpers shared by
 * every package. One home for the literals so scanners, parsers and the
 * printer never re-derive "what counts as a line break" independently:
 * LF, lone CR, and CRLF (counted as one break) — matching the lexer,
 * SourceText indexing and the renderer's EOL options.
 */

export const LF = "\n";
export const CR = "\r";
export const CRLF = "\r\n";
export const TAB = "\t";
export const SPACE = " ";
export const BACKTICK = "`";
export const DOUBLE_QUOTE = '"';
export const SINGLE_QUOTE = "'";
export const UTF8_BOM = "\uFEFF";

/** First line break (CRLF preferred at a CR), for exec-based detection. */
export const LINE_BREAK_ANY = /\r\n|\r|\n/g;

/**
 * @param {string | undefined} ch Single code unit.
 * @returns {boolean} True for LF or CR.
 */
export function isLineBreakChar(ch) {
  return ch === LF || ch === CR;
}

/**
 * @param {string} text
 * @param {number} from Inclusive start offset.
 * @param {number} to Exclusive end offset (clamped to text length).
 * @returns {boolean} True when any line break exists in source[from..to].
 */
export function hasLineBreakInRange(text, from, to) {
  const end = Math.min(to, text.length);
  // Bounded scan: segments between tokens are short, while an unbounded
  // indexOf for CR would scan to EOF on every call when none exists.
  for (let i = from; i < end; i += 1) {
    const ch = text[i];
    if (ch === LF || ch === CR) return true;
  }
  return false;
}

/**
 * Count logical line breaks in source[from..to); CRLF counts once.
 * @param {string} text @param {number} from @param {number} to
 * @returns {number}
 */
export function countLineBreaks(text, from, to) {
  if (to <= from) return 0;
  const slice = text.slice(from, Math.min(to, text.length));
  return (slice.match(new RegExp(LINE_BREAK_ANY.source, "g")) ?? []).length;
}

/**
 * @param {string} text
 * @returns {boolean} True when the text ends with LF, CR or CRLF.
 */
export function endsWithLineBreak(text) {
  return text.endsWith(LF) || text.endsWith(CR);
}

/**
 * @param {string} text
 * @returns {string | null} The first line-break spelling in the text.
 */
export function firstLineBreak(text) {
  const match = LINE_BREAK_ANY.exec(text);
  LINE_BREAK_ANY.lastIndex = 0;
  return match ? match[0] : null;
}
