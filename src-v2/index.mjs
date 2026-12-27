/**
 * @fileoverview Public API facade for fc-format v2 core.
 *
 * Only the exports re-exported here are the supported surface for CLI,
 * extension host and tests. Package internals may change freely between
 * phases; this list changes deliberately and is snapshot-tested in
 * `tests-v2/api.test.mjs`.
 */

export { lexSource } from "./lex/lexer.mjs";
export {
  OPTIONS,
  ConfigError,
  defaultLeaves,
  isObject,
  validateLeaf,
  optionLeaves,
  nestLeaves,
} from "./config/registry.mjs";
export { SourceText, createSourceText } from "./core/source.mjs";
export { NodeKind, createNode, isNodeKind } from "./syntax/ast.mjs";
export { parseSource, parseTolerantSource } from "./syntax/parser.mjs";
export { PARSE_DIAGNOSTIC_CODES } from "./syntax/diagnostics.mjs";
export { formatSource, computeRangeEdits } from "./format/format.mjs";
