/**
 * @fileoverview FC lexer package entry (the doc.go of this package).
 *
 * Pure and lossless: tokens cover the whole input in order, trivia keeps
 * its original bytes, spans are UTF-16 offsets. Implementation is split
 * by responsibility — `tokens.mjs` (closed vocabulary), `literals.mjs`
 * (one scanner per literal family), `scanner.mjs` (dispatch loop) — and
 * pinned against the 1.12.0 oracle plus the v1 lexer as differential
 * oracle (see tests-v2/lex.test.mjs) until the v2 cutover.
 */

export { lexSource } from "./scanner.mjs";
export { TOKEN_CHANNELS, SCANNER_KINDS, DIAGNOSTIC_CODES } from "./tokens.mjs";
