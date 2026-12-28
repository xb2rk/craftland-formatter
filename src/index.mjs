/**
 * @fileoverview Public API facade for fc-format v2 core.
 *
 * Only the exports re-exported here are the supported surface for CLI,
 * extension host and tests. Package internals may change freely between
 * phases; this list changes deliberately and is snapshot-tested in
 * `tests/api.test.mjs`.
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
export { buildProjectIndex, createFileUnit } from "./resolve/project.mjs";
export { WorkspaceIndex } from "./symbols/index.mjs";
export {
  findDefinition,
  getDocumentLinks,
  getDocumentSymbols,
  getFoldingRanges,
  getLocalCompletions,
  getMemberCompletions,
  getSignatureHelp,
  searchWorkspaceSymbols,
} from "./symbols/query.mjs";
export {
  hashSource,
  isValidSnapshot,
  restoreIndex,
  serializeIndex,
} from "./symbols/persist.mjs";
export { extractGraph } from "./graphify/extractor.mjs";
export { computeCircularCycles, queryBlastRadius } from "./graphify/query.mjs";
export { lintDocument, lintSource, applySafeLintFixes } from "./lint/engine.mjs";
export { BUILTIN_RULES, RULES_BY_ID } from "./lint/rules/index.mjs";
