/**
 * @fileoverview File-scope collection shared by the semantic lint rules
 * (duplicate-definition, unresolved-identifier, unknown-type, call-arity,
 * type-mismatch).
 *
 * This is deliberately a *lite* resolver: it reuses the IDE indexer
 * (symbols/indexer.mjs) import resolution and symbol extraction what
 * exists today, without claiming full scope/shadowing semantics.
 * Rules built on it must therefore stay Tier B (warn) unless their
 * checks are purely syntactic over the collected sets — the compiler
 * parity of each rule is pinned in scripts/probe-lint-vs-compiler.mjs.
 */

import { extractSymbols, flattenSymbols } from "../symbols/extractor.mjs";
import { getFileIndex, resolveImportPath } from "../symbols/indexer.mjs";
import { SCALAR_TYPES } from "../syntax/types.mjs";
import { FOUNDATIONAL_TYPE_NAMES } from "./foundational-types.mjs";

/** Built-in generic containers whose element types are parameterized. */
export const BUILTIN_GENERIC_TYPES = new Set(["List", "Map"]);

/** Type names that are always known without any import. */
export const ALWAYS_KNOWN_TYPES = new Set([...SCALAR_TYPES, ...BUILTIN_GENERIC_TYPES]);

/** Symbol kinds that introduce a usable type name. `define UUID : object`
 *  in StdLibrary is the canonical example: type aliases and defines are
 *  how the engine libraries name their scalar-ish types. */
const TYPE_KINDS = new Set(["Tuple", "Component", "Enum", "Graph", "Define", "Alias"]);

/**
 * Syntax-channel tokens of the lint context.
 * @param {import("../types/lint.js").LintContext} context
 * @returns {readonly import("../types/ast.js").Token[]}
 */
export function syntaxTokens(context) {
  return (context.tokens ?? []).filter((t) => t.channel === "syntax");
}

/**
 * Syntax tokens whose span lies inside [start, end].
 * @param {readonly import("../types/ast.js").Token[]} tokens
 * @param {number} start
 * @param {number} end
 */
export function tokensInRange(tokens, start, end) {
  return tokens.filter((t) => t.start >= start && t.end <= end);
}

/**
 * File kind from the linted path (mirrors lintSource's selection).
 * @param {import("../types/lint.js").LintContext} context
 * @returns {"fcg" | "fcc"}
 */
export function fileKindOf(context) {
  return context.filePath && context.filePath.endsWith(".fcc") ? "fcc" : "fcg";
}

/**
 * Symbols extracted from the file currently being linted.
 * @param {import("../types/lint.js").LintContext} context
 */
export function ownSymbols(context) {
  if (!context.tree) return [];
  try {
    return extractSymbols(context.tree, fileKindOf(context)) ?? [];
  } catch {
    return [];
  }
}

/**
 * All symbol names declared by this file (top-level and graph members),
 * via the extractor's flat map.
 * @param {import("../types/lint.js").LintContext} context
 * @returns {Map<string, any>}
 */
export function ownFlatSymbols(context) {
  try {
    return flattenSymbols(ownSymbols(context));
  } catch {
    return new Map();
  }
}

/**
 * Import bindings of this file: alias (or from-member name) -> raw path.
 * @param {import("../types/lint.js").LintContext} context
 * @returns {Array<{ binding: string, rawPath: string, token: any }>}
 */
export function importBindings(context) {
  const bindings = [];
  const visit = (node) => {
    if (node.kind === "Import") {
      const toks = tokensInRange(syntaxTokens(context), node.start, node.end);
      let rawPath = "";
      let binding = "";
      let bindingToken;
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if ((t.kind === "INTERPRETED_STRING_LIT" || t.kind === "RAW_STRING_LIT" || t.kind === "STRING_LIT") && !rawPath) {
          rawPath = t.text.replace(/^"|"$/g, "");
        }
        if (t.text === "as" && toks[i + 1]) {
          binding = toks[i + 1].text;
          bindingToken = toks[i + 1];
        }
      }
      if (!binding && toks[0]?.text === "import" && toks[1]?.kind === "IDENTIFIER") {
        binding = toks[1].text; // import Name from "..."
        bindingToken = toks[1];
      }
      if (binding) bindings.push({ binding, rawPath, token: bindingToken });
    }
    for (const child of node.children ?? []) visit(child);
  };
  if (context.tree) visit(context.tree);
  return bindings;
}

/**
 * Cross-file scope obtained through the indexer: for each import binding,
 * the resolved file's flat symbols. Files that cannot be resolved (e.g.
 * headless CI without Studio libraries) are reported in `unresolvedImports`
 * so callers can skip checks that would otherwise flood false positives.
 *
 * @param {import("../types/lint.js").LintContext} context
 * @returns {{
 *   byAlias: Map<string, { rawPath: string, flat: Map<string, any> | null }>,
 *   exportedNames: Set<string>,
 *   typeNames: Set<string>,
 *   signatures: Map<string, { params: string, returnType: string }>,
 *   unresolvedImports: string[],
 * }}
 */
export function importedScope(context) {
  const byAlias = new Map();
  const exportedNames = new Set();
  // Foundational engine types (StdLibrary defines like UUID) are in
  // scope for every file whether imported or not — mirror the
  // compiler's implicit availability so verdicts match across machines
  // with and without a Studio install (see foundational-types.mjs).
  const typeNames = new Set([...ALWAYS_KNOWN_TYPES, ...FOUNDATIONAL_TYPE_NAMES]);
  const signatures = new Map();
  const unresolvedImports = [];
  if (!context.filePath) {
    // In-memory buffers (tests, unsaved editors): imports cannot be
    // resolved, so report every binding as unresolved — callers treat
    // that as "stay silent" instead of flooding false positives.
    for (const { binding, rawPath } of importBindings(context)) {
      byAlias.set(binding, { rawPath, flat: null });
      unresolvedImports.push(binding);
    }
    return { byAlias, exportedNames, typeNames, signatures, unresolvedImports };
  }

  for (const { binding, rawPath } of importBindings(context)) {
    let flat = null;
    let treeSymbols = [];
    try {
      const resolved = rawPath ? resolveImportPath(context.filePath, rawPath) : null;
      if (resolved) {
        const index = getFileIndex(resolved);
        flat = index?.flatSymbols ?? null;
        treeSymbols = index?.symbols ?? [];
      }
    } catch {
      flat = null;
    }
    byAlias.set(binding, { rawPath, flat });
    if (!flat) {
      unresolvedImports.push(binding);
      continue;
    }
    for (const [name, symbol] of flat) {
      exportedNames.add(name);
      if (TYPE_KINDS.has(symbol.kind)) typeNames.add(name);
      if ((symbol.kind === "Function" || symbol.kind === "EventListener") && symbol.signature) {
        signatures.set(`${binding}.${name}`, symbol.signature);
      }
    }
    // The flat map is keyed by bare name, so an enum member sharing the
    // enum's name (e.g. member `Rarity` inside `enum Rarity`) overwrites
    // the enum entry — collect type names from the symbol TREE as well.
    const walkTypes = (nodes) => {
      for (const node of nodes ?? []) {
        if (TYPE_KINDS.has(node.kind)) typeNames.add(node.name);
        walkTypes(node.children);
      }
    };
    walkTypes(treeSymbols);
  }

  // Foundational libraries are implicitly in scope in FC (the compiler
  // resolves their symbols without an explicit import in many files).
  // Merge them dynamically when resolvable so bare-identifier and
  // arity checks see engine globals; report resolution success so
  // callers can stay silent in headless environments instead of
  // flooding false positives.
  let foundationalResolved = false;
  for (const baseName of ["StdLibrary.fcc", "EditorGenLib.fcc"]) {
    try {
      const resolved = resolveImportPath(context.filePath, baseName);
      if (!resolved) continue;
      const index = getFileIndex(resolved);
      const flat = index?.flatSymbols;
      if (!flat) continue;
      foundationalResolved = true;
      for (const [name, symbol] of flat) {
        exportedNames.add(name);
        if (TYPE_KINDS.has(symbol.kind)) typeNames.add(name);
        if ((symbol.kind === "Function" || symbol.kind === "EventListener") && symbol.signature) {
          if (!signatures.has(name)) signatures.set(name, symbol.signature);
        }
      }
      const walkFoundationalTypes = (nodes) => {
        for (const node of nodes ?? []) {
          if (TYPE_KINDS.has(node.kind)) typeNames.add(node.name);
          walkFoundationalTypes(node.children);
        }
      };
      walkFoundationalTypes(index.symbols);
    } catch {
      // Resolution is best-effort; foundationalResolved stays false.
    }
  }
  return { byAlias, exportedNames, typeNames, signatures, unresolvedImports, foundationalResolved };
}

/**
 * Count top-level parameters in an extractor signature params string
 * (e.g. "hp int, target Entity"). Returns -1 when the string looks
 * unparseable for counting (unbalanced brackets) so callers skip.
 *
 * @param {string} params
 * @returns {number}
 */
export function countSignatureParams(params) {
  if (!params || !params.trim()) return 0;
  let depth = 0;
  let commas = 0;
  for (const ch of params) {
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) commas++;
  }
  if (depth !== 0) return -1;
  return commas + 1;
}

/**
 * Required/total parameter counts for a signature params string.
 * Parameters with a default (`name Type = value`, '=' at top level)
 * are optional: callers may omit trailing ones. Returns null when
 * the string is unbalanced (caller skips the check).
 *
 * @param {string} params
 * @returns {{ required: number, total: number } | null}
 */
export function signatureParamRange(params) {
  const split = splitTopLevelParamsString(params);
  if (split === null) return null;
  if (split.length === 1 && split[0].trim() === "") return { required: 0, total: 0 };
  let required = 0;
  for (const part of split) {
    let d = 0;
    let hasDefault = false;
    for (let i = 0; i < part.length; i++) {
      const ch = part[i];
      if (ch === "<" || ch === "(" || ch === "[" || ch === "{") d++;
      else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") d--;
      else if (ch === "=" && d === 0 && part[i + 1] !== "=" && part[i - 1] !== "!" && part[i - 1] !== "<" && part[i - 1] !== ">") {
        hasDefault = true;
      }
    }
    if (!hasDefault) required++;
  }
  return { required, total: split.length };
}

/**
 * Split a signature params string on top-level commas.
 * Returns null when brackets are unbalanced.
 *
 * @param {string} params
 * @returns {string[] | null}
 */
export function splitTopLevelParamsString(params) {
  const split = [""];
  let depth = 0;
  for (const ch of params ?? "") {
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === "," && depth === 0) split.push("");
    else split[split.length - 1] += ch;
  }
  if (depth !== 0) return null;
  return split;
}

/**
 * Declared type name of one signature parameter part
 * ("hp int" -> "int", "out var value int" -> "int",
 *  "items List<int>" -> "List"). Null when no recognizable type token.
 *
 * @param {string} part
 * @returns {string | null}
 */
export function signatureParamType(part) {
  const words = part.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  // Type is the first token after the name; extras (default value) follow.
  let type = words[1];
  if (words[0] === "out") type = words[1] === "var" ? words[3] : words[2];
  if (!type) return null;
  const genericBase = type.split("<")[0];
  return genericBase || null;
}

/**
 * Parse (name, type) pairs from Signature-node tokens.
 * Handles `name Type`, `out var name Type`, and `out name Type` forms.
 * Type is the first type token (generic base for `List<int>` etc.).
 *
 * @param {readonly any[]} sigTokens tokens inside the Signature span
 * @returns {Array<{ name: string, type: string, nameToken: any, typeToken: any }>}
 */
export function parseSignatureParams(sigTokens) {
  const openIdx = sigTokens.findIndex((t) => t.text === "(");
  if (openIdx < 0) return [];
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < sigTokens.length; i++) {
    if (sigTokens[i].text === "(") depth++;
    else if (sigTokens[i].text === ")") {
      depth--;
      if (depth === 0) { closeIdx = i; break; }
    }
  }
  if (closeIdx < 0) return [];
  const inner = sigTokens.slice(openIdx + 1, closeIdx);
  const parts = [[]];
  let d = 0;
  for (const tok of inner) {
    if (tok.text === "<" || tok.text === "(" || tok.text === "[" || tok.text === "{") d++;
    else if (tok.text === ">" || tok.text === ")" || tok.text === "]" || tok.text === "}") d--;
    if (tok.text === "," && d === 0) parts.push([]);
    else parts.at(-1).push(tok);
  }
  const params = [];
  for (const part of parts) {
    if (part.length === 0) continue;
    let nameIdx = 0;
    if (part[0].text === "out") nameIdx = part[1]?.text === "var" ? 2 : 1;
    const nameToken = part[nameIdx];
    const typeToken = part[nameIdx + 1];
    if (nameToken && typeToken) {
      params.push({ name: nameToken.text, type: typeToken.text, nameToken, typeToken });
    }
  }
  return params;
}

/**
 * Classify a literal starting at token index `i` in a syntax token list.
 * Handles an optional leading '-' for numbers.
 *
 * @param {readonly any[]} tokens syntax tokens
 * @param {number} i index of the first value token
 * @returns {"int" | "float" | "string" | "bool" | null}
 */
export function literalKindAt(tokens, i) {
  let tok = tokens[i];
  if (!tok) return null;
  if (tok.text === "-" || tok.text === "+") {
    tok = tokens[i + 1];
    if (!tok) return null;
  }
  if (tok.kind === "INTERPRETED_STRING_LIT" || tok.kind === "RAW_STRING_LIT" || tok.kind === "STRING_LIT" || tok.text.startsWith('"') || tok.text.startsWith("`")) {
    return "string";
  }
  if (tok.text === "true" || tok.text === "false") return "bool";
  if (/^0[xX][0-9a-fA-F_]+$/.test(tok.text) || /^\d+$/.test(tok.text)) return "int";
  if (/^(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(tok.text) && /[.eE]/.test(tok.text)) return "float";
  return null;
}

/**
 * Scalar compatibility for literal assignment checks.
 * @param {string} declaredType
 * @param {string} literalKind
 * @returns {boolean}
 */
export function literalCompatible(declaredType, literalKind) {
  switch (declaredType) {
    case "int":
    case "int64":
      return literalKind === "int";
    case "float":
      return literalKind === "int" || literalKind === "float";
    case "string":
    case "LocString":
      return literalKind === "string";
    case "bool":
      return literalKind === "bool";
    default:
      return true; // non-scalar declared types are out of scope for the lite checker
  }
}

export { SCALAR_TYPES };
