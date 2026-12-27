/**
 * @fileoverview Syntax-token cursor over one lexed source.
 *
 * The parser consumes only syntax-channel tokens (error-channel INVALID
 * tokens stay visible so malformed input fails in the parser with a span,
 * never silently). Trivia lookup for statement termination goes through
 * raw offsets plus the source text: the FC lexer inserts EOS in the
 * oracle, but the formatter lexer preserves bytes instead (GRAMMAR §2.7),
 * so line-break facts are derived here from token line numbers.
 */

import { lexSource } from "../lex/lexer.mjs";

/**
 * @typedef {import("../lex/tokens.mjs").Token} Token
 * @typedef {import("./diagnostics.mjs").ParseDiagnostic} ParseDiagnostic
 */

export class TokenStream {
  /** @param {string} source @param {readonly Token[]} tokens */
  constructor(source, tokens) {
    this.source = source;
    this.tokens = tokens.filter((token) => token.channel !== "trivia");
    this.index = 0;
  }

  /** @returns {Token | null} */
  current() {
    return this.tokens[this.index] ?? null;
  }

  /**
   * @param {number} [ahead] How many tokens past the cursor to inspect.
   * @returns {Token | null}
   */
  peek(ahead = 1) {
    return this.tokens[this.index + ahead] ?? null;
  }

  /** @returns {Token | null} */
  previous() {
    return this.index > 0 ? this.tokens[this.index - 1] : null;
  }

  /** @returns {boolean} */
  done() {
    return this.index >= this.tokens.length;
  }

  /**
   * @param {string} text
   * @returns {boolean}
   */
  at(text) {
    return this.current()?.text === text;
  }

  /**
   * Consume and return the current token (null at EOF, never throws).
   * @returns {Token | null}
   */
  take() {
    const token = this.current();
    if (token) this.index += 1;
    return token;
  }

  /**
   * True when a line break exists in the raw source between two offsets.
   * @param {number} from Inclusive start offset.
   * @param {number} to Exclusive end offset.
   * @returns {boolean}
   */
  hasLineBreakBetween(from, to) {
    if (to <= from) return false;
    const slice = this.source.slice(from, Math.min(to, this.source.length));
    return slice.includes("\n") || slice.includes("\r");
  }
}

/**
 * @param {string} source
 * @returns {{ stream: TokenStream, lexDiagnostics: import("../lex/tokens.mjs").LexDiagnostic[] }}
 */
export function createTokenStream(source) {
  const { tokens, diagnostics } = lexSource(source);
  return { stream: new TokenStream(source, tokens), lexDiagnostics: diagnostics };
}
