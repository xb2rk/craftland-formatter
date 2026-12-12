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
  /** @type {Map<string, Map<string, string>>} type name -> field name -> field type */
  const memberTypes = new Map();
  const unresolvedImports = [];
  if (!context.filePath) {
    // In-memory buffers (tests, unsaved editors): imports cannot be
    // resolved, so report every binding as unresolved — callers treat
    // that as "stay silent" instead of flooding false positives.
    for (const { binding, rawPath } of importBindings(context)) {
      byAlias.set(binding, { rawPath, flat: null });
      unresolvedImports.push(binding);
    }
    return { byAlias, exportedNames, typeNames, signatures, unresolvedImports, memberTypes, foundationalResolved: false };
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
    collectMemberTypesFromTree(treeSymbols, memberTypes);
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
      collectMemberTypesFromTree(index.symbols, memberTypes);
    } catch {
      // Resolution is best-effort; foundationalResolved stays false.
    }
  }
  return { byAlias, exportedNames, typeNames, signatures, unresolvedImports, memberTypes, foundationalResolved };
}

/**
 * Collect Tuple/Component field types from a symbol tree into
 * memberTypes: type name -> (field name -> field type string).
 * Field type is the first word of the extractor's Property detail
 * (e.g. "int = 0" -> "int", "List<int> = nil" -> "List<int>").
 *
 * @param {any[]} nodes
 * @param {Map<string, Map<string, string>>} memberTypes
 */
export function collectMemberTypesFromTree(nodes, memberTypes) {
  for (const node of nodes ?? []) {
    // Graph symbols also carry Property members (typed fields), so a
    // graph-typed variable's member types resolve the same way.
    if (node.kind === "Tuple" || node.kind === "Component" || node.kind === "Graph") {
      let fields = memberTypes.get(node.name);
      if (!fields) {
        fields = new Map();
        memberTypes.set(node.name, fields);
      }
      for (const child of node.children ?? []) {
        if (child.kind !== "Property") continue;
        const typeWord = String(child.detail ?? "").trim().split(/\s+/)[0];
        if (typeWord) fields.set(child.name, typeWord);
      }
    }
    collectMemberTypesFromTree(node.children, memberTypes);
  }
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
      // Probe-verified: the compiler coerces numeric literals/values
      // into string parameters and declarations (int-lit-to-string-param
      // exits 0), so numeric -> string is compatible in both directions
      // of the checker. String -> numeric remains a mismatch.
      return literalKind === "string" || literalKind === "int" || literalKind === "float";
    case "bool":
      return literalKind === "bool";
    default:
      return true; // non-scalar declared types are out of scope for the lite checker
  }
}

export { SCALAR_TYPES };

/**
 * Element type of a List<T>/Map<K,V> type string.
 * @returns {{ type: string, viaMap: boolean } | null}
 */
export function indexElementTypeOf(typeStr) {
  if (!typeStr) return null;
  const m = /^(List|Map)\s*<([\s\S]*)>$/.exec(String(typeStr).trim());
  if (!m) return null;
  const parts = splitTopLevelParamsString(m[2]);
  if (m[1] === "List") {
    const type = parts?.[0]?.trim();
    return type ? { type, viaMap: false } : null;
  }
  return parts && parts.length === 2 ? { type: parts[1].trim(), viaMap: true } : null;
}

/**
 * Index of the token matching the opener at `openIdx` (depth counting),
 * or -1 when unbalanced within `tokens`.
 */
export function findMatchingToken(tokens, openIdx, openText, closeText) {
  let depth = 0;
  for (let j = openIdx; j < tokens.length; j++) {
    if (tokens[j].text === openText) depth++;
    else if (tokens[j].text === closeText) {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/**
 * Resolve an assignment-target chain starting at `startIdx`:
 * consecutive `[...]` index segments and `.field` member segments
 * applied to `initialType` (probe-verified shapes, 2026-12-12:
 * `xs[0][1].Count`, `m["k"][0]`, `Make().Inner.Count`,
 * `Make()[0].Count`). Stops before a call segment (`a.B(...)` is a
 * call, not a plain field read) and returns null when any step cannot
 * be resolved confidently.
 *
 * @returns {{ type: string, nextIdx: number, lastKind: string, lastFieldToken: any } | null}
 *   `nextIdx` is the first token after the chain (callers expect `=`).
 */
export function resolveTargetChain(tokens, startIdx, initialType, memberTypes) {
  let type = initialType ?? null;
  let idx = startIdx;
  let segments = 0;
  let lastKind = null;
  let lastFieldToken = null;
  while (type) {
    const tok = tokens[idx];
    if (tok?.text === "[") {
      const closeIdx = findMatchingToken(tokens, idx, "[", "]");
      if (closeIdx < 0) return null;
      const elt = indexElementTypeOf(type);
      if (!elt) return null;
      type = elt.type;
      lastKind = elt.viaMap ? "mapIndex" : "listIndex";
      lastFieldToken = null;
      idx = closeIdx + 1;
      segments++;
      continue;
    }
    if (tok?.text === "." && tokens[idx + 1]?.kind === "IDENTIFIER" && tokens[idx + 2]?.text !== "(") {
      const base = baseTypeName(type);
      const fieldType = base ? memberTypes.get(base)?.get(tokens[idx + 1].text) : undefined;
      if (!fieldType) return null;
      type = fieldType;
      lastKind = "member";
      lastFieldToken = tokens[idx + 1];
      idx += 2;
      segments++;
      continue;
    }
    break;
  }
  if (segments === 0) return null;
  return { type, nextIdx: idx, lastKind, lastFieldToken };
}

/** Strip qualifiers/generics from a type string to its base name. */
export function baseTypeName(typeStr) {
  if (!typeStr) return null;
  const trimmed = String(typeStr).trim();
  const angle = trimmed.indexOf("<");
  const base = angle >= 0 ? trimmed.slice(0, angle).trim() : trimmed;
  const dot = base.lastIndexOf(".");
  // Extractor-formatted type strings may contain spaces around dots
  // ("ProbeTypes . ProbeData") — trim the segment.
  return dot >= 0 ? base.slice(dot + 1).trim() : base;
}

/**
 * Infer the type of an expression over a syntax-token slice.
 *
 * Scope of the inference is deliberately the probe-proven subset
 * (2026-12-12 differential probes 6-10): literals, identifiers with
 * known declared types, member access on known tuple/component
 * types, list/map indexing (reads yield element type, including
 * nested chains; the compiler DOES judge mismatched index reads in
 * decl/assign/call-arg positions), resolved calls, parentheses,
 * unary - (string operand rejected), and binary operators with
 * LEFT-DRIVEN typing (numeric-left + string-right is a compiler
 * rejection; string-left concatenation coerces and is accepted).
 * The only assignment leniency is numeric→string coercion, handled
 * by callers via typesCompatible. Anything else yields type null
 * ("unknown — do not judge").
 *
 * @param {readonly any[]} tokens syntax tokens of the whole file
 * @param {number} start first token index of the expression
 * @param {number} end exclusive end index
 * @param {{
 *   declared: Map<string, string>,
 *   memberTypes: Map<string, Map<string, string>>,
 *   signaturesQualified: Map<string, { params: string, returnType: string }>,
 *   signaturesBare: Map<string, { params: string, returnType: string }>,
 * }} env
 * @returns {{ type: string | null, issues: Array<{ token: any, message: string }> }}
 */
export function inferExprType(tokens, start, end, env) {
  const issues = [];
  let pos = start;
  const peek = () => tokens[pos];
  const categoryOf = (type) => {
    if (!type) return null;
    if (type === "string" || type === "LocString") return "string";
    if (type === "int" || type === "int64" || type === "float" || type === "Number") return "number";
    if (type === "bool") return "bool";
    return "other";
  };

  function parsePrimary() {
    const tok = peek();
    if (!tok || pos >= end) return { type: null, first: tok };
    if (tok.text === "(") {
      pos++;
      const inner = parseComparison();
      if (peek()?.text === ")") pos++;
      return inner;
    }
    if (tok.text === "-" || tok.text === "+") {
      const signTok = tok;
      pos++;
      const operand = parsePrimary();
      // Unary +/- on a string operand is a compiler rejection
      // (Error_NonNumericForArithmetic, probe-verified 2026-12-12).
      if (categoryOf(operand.type) === "string") {
        issues.push({
          token: operand.first ?? signTok,
          message: `Type mismatch: unary '${signTok.text}' applied to a string operand.`,
        });
      }
      return { type: operand.type, first: signTok };
    }
    const first = tok;
    const kind = literalKindAt(tokens, pos);
    if (kind) {
      // literalKindAt may consume a leading sign via its own lookahead;
      // here tok is the literal token itself (sign handled above).
      pos++;
      return { type: kind, first };
    }
    if (tok.kind === "IDENTIFIER") {
      pos++;
      return { type: env.declared.get(tok.text) ?? null, first, rootName: tok.text };
    }
    pos++;
    return { type: null, first };
  }

  function parsePostfix() {
    let node = parsePrimary();
    let chain = node.rootName ?? null;
    while (pos < end) {
      const tok = peek();
      // Generic angle group glued to the previous token (`thisEntity<T>`,
      // `entity<Player>`): skip it_balanced so '<' is never mistaken for
      // a comparison. Spaced `a < b` comparisons are unaffected.
      if (tok?.text === "<" && pos > start && tokens[pos - 1].end === tok.start) {
        let angle = 0;
        while (pos < end) {
          const t = tokens[pos].text;
          pos++;
          if (t === "<") angle++;
          else if (t === ">") angle--;
          else if (t === ">>") angle -= 2;
          if (angle <= 0) break;
        }
        chain = null;
        continue;
      }
      // Cast: `expr as Type` (type may be qualified and/or generic).
      if (tok?.text === "as") {
        pos++;
        const typeParts = [];
        while (pos < end && (peek()?.kind === "IDENTIFIER" || peek()?.text === ".")) {
          typeParts.push(peek().text);
          pos++;
          if (peek()?.text === "<") {
            let angle = 0;
            while (pos < end) {
              const t = tokens[pos].text;
              typeParts.push(t);
              pos++;
              if (t === "<") angle++;
              else if (t === ">") angle--;
              else if (t === ">>") angle -= 2;
              if (angle <= 0) break;
            }
          }
          if (peek()?.text !== ".") break;
        }
        if (typeParts.length > 0) node = { type: typeParts.join(""), first: node.first };
        chain = null;
        continue;
      }
      if (tok?.text === ".") {
        const memberTok = tokens[pos + 1];
        if (!memberTok) break;
        if (tokens[pos + 2]?.text === "(") {
          // Call: chain.member(...)
          const qualified = chain ? `${chain}.${memberTok.text}` : memberTok.text;
          const signature = env.signaturesQualified.get(qualified);
          if (!signature) {
            // Unknown callee: consume the argument list, type unknown.
            pos += 2;
            skipBalancedParens();
            node = { type: null, first: node.first };
            chain = null;
            continue;
          }
          pos += 2; // move to '('
          consumeCallArgs();
          node = { type: signature.returnType || null, first: node.first };
          chain = null;
          continue;
        }
        // Plain member access.
        pos += 2;
        const base = baseTypeName(node.type);
        const fieldType = base ? env.memberTypes.get(base)?.get(memberTok.text) : undefined;
        node = { type: fieldType ?? null, first: node.first };
        chain = null;
        continue;
      }
      if (tok?.text === "[") {
        // Indexing: List<T> -> T, Map<K,V> -> V, otherwise unknown.
        pos++;
        parseComparison();
        if (peek()?.text === "]") pos++;
        node = { type: indexElementType(node.type), first: node.first };
        chain = null;
        continue;
      }
      if (tok?.text === "(") {
        // Bare call on the current node (root identifier function).
        const signature = node.rootName ? env.signaturesBare.get(node.rootName) : undefined;
        consumeCallArgs();
        node = { type: signature?.returnType || null, first: node.first };
        chain = null;
        continue;
      }
      break;
    }
    return node;
  }

  function skipBalancedParens() {
    if (peek()?.text !== "(") return;
    let depth = 0;
    while (pos < end) {
      const t = tokens[pos].text;
      pos++;
      if (t === "(") depth++;
      else if (t === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
  }

  function consumeCallArgs() {
    if (peek()?.text !== "(") return;
    pos++; // '('
    let depth = 1;
    while (pos < end && depth > 0) {
      const before = pos;
      parseComparison();
      if (pos === before) pos++; // guarantee progress on stray tokens
      if (peek()?.text === ",") pos++;
      else if (peek()?.text === ")") { pos++; depth = 0; }
    }
  }

  function indexElementType(baseType) {
    if (!baseType) return null;
    const m = /^(List|Map)\s*<([\s\S]*)>$/.exec(String(baseType).trim());
    if (!m) return null;
    if (m[1] === "List") return m[2].trim();
    const parts = splitTopLevelParamsString(m[2]);
    return parts && parts.length === 2 ? parts[1].trim() : null;
  }

  function parseMultiplicative() {
    let left = parsePostfix();
    while (pos < end && (peek()?.text === "*" || peek()?.text === "/")) {
      const op = peek();
      pos++;
      const right = parsePostfix();
      left = combineBinary(left, op, right);
    }
    return left;
  }

  function combineBinary(left, op, right) {
    const lc = categoryOf(left.type);
    const rc = categoryOf(right.type);
    const first = left.first ?? op;
    if (["+", "-", "*", "/", "&", "|", "^", "<<", ">>"].includes(op.text)) {
      if (lc === "number" && rc === "string") {
        issues.push({
          token: right.first ?? op,
          message: `Type mismatch: operator '${op.text}' between number and string operands.`,
        });
        return { type: left.type, first };
      }
      if (lc === "string") return { type: "string", first };
      if (lc === "number" && rc === "number") {
        const type = left.type === "float" || right.type === "float" ? "float"
          : left.type === "Number" || right.type === "Number" ? "Number"
          : "int";
        return { type, first };
      }
      return { type: null, first };
    }
    // Comparisons and logical operators: compiler is lenient, result bool.
    return { type: "bool", first };
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    while (pos < end) {
      const text = peek()?.text ?? "";
      // The lexer emits shift operators as two adjacent '<'/'>' tokens;
      // treat an adjacent pair as one shift operator at additive level
      // (spaced `a < b < c` comparisons stay comparisons).
      const isShiftPair = (text === "<" || text === ">") &&
        tokens[pos + 1]?.text === text && tokens[pos].end === tokens[pos + 1].start;
      if (isShiftPair) {
        const op = { text: text + text, start: peek().start, end: tokens[pos + 1].end };
        pos += 2;
        const right = parseMultiplicative();
        left = combineBinary(left, op, right);
        continue;
      }
      if (!["+", "-", "&", "|", "^", "<<", ">>"].includes(text)) break;
      const op = peek();
      pos++;
      const right = parseMultiplicative();
      left = combineBinary(left, op, right);
    }
    return left;
  }

  function parseComparison() {
    let left = parseAdditive();
    while (pos < end && ["==", "!=", "<", ">", "<=", ">=", "&&", "||"].includes(peek()?.text ?? "")) {
      const op = peek();
      pos++;
      const right = parseAdditive();
      left = combineBinary(left, op, right);
    }
    return left;
  }

  const result = parseComparison();
  return { type: result.type, issues };
}

/**
 * Collect the declared-name map for one function node: parameters
 * (from its Signature) plus `var` declarations in its body, including
 * inferred literal types (`var x = 1` -> int). Names declared with
 * conflicting types land in `ambiguous` and must not be judged.
 * Shared by type-mismatch (Tier A literal checks) and
 * inferred-type-mismatch (Tier B typed-expression checks).
 *
 * @param {readonly any[]} tokens syntax tokens of the file
 * @param {any} fnNode Function/EventListener CST node
 * @returns {{ declared: Map<string, string>, ambiguous: Set<string>, body: any, signature: any }}
 */
export function collectFunctionDeclared(tokens, fnNode) {
  const signature = (fnNode.children ?? []).find((c) => c.kind === "Signature");
  const body = (fnNode.children ?? []).find((c) => c.kind === "CodeBlock");
  /** @type {Map<string, string>} */
  const declared = new Map();
  /** @type {Set<string>} */
  const ambiguous = new Set();
  const declare = (name, type) => {
    if (declared.has(name) && declared.get(name) !== type) ambiguous.add(name);
    else if (!ambiguous.has(name)) declared.set(name, type);
  };
  if (signature) {
    for (const p of parseSignatureParams(tokensInRange(tokens, signature.start, signature.end))) {
      declare(p.name, p.type);
    }
  }
  if (body) {
    const bodyTokens = tokensInRange(tokens, body.start, body.end);
    for (let i = 0; i < bodyTokens.length; i++) {
      if (bodyTokens[i].text !== "var") continue;
      const nameTok = bodyTokens[i + 1];
      const typeTokOrEq = bodyTokens[i + 2];
      if (!nameTok || nameTok.kind !== "IDENTIFIER") continue;
      if (typeTokOrEq?.text === "=") {
        const kind = literalKindAt(bodyTokens, i + 3);
        if (kind) declare(nameTok.text, kind);
      } else if (typeTokOrEq && /^[A-Za-z_][A-Za-z0-9_]*$/.test(typeTokOrEq.text)) {
        // Primitive type tokens carry their own kinds (INT, FLOAT, ...)
        // rather than IDENTIFIER — accept any word-shaped token here.
        // Capture the FULL type token run (qualified/generic forms like
        // ProbeTypes.ProbeData or List<int>) up to '=' — but stop at a
        // line break once the type is complete, because uninitialized
        // declarations (`var xs List<int>` with no '=') would otherwise
        // swallow the following statement (found by whole-tree audit).
        let typeText = "";
        let angleDepth = 0;
        for (let j = i + 2; j < bodyTokens.length; j++) {
          const tok = bodyTokens[j];
          if (tok.text === "=" && angleDepth === 0) break;
          if (tok.text === ";") break;
          if (tok.text === "<") angleDepth++;
          else if (tok.text === ">") angleDepth = Math.max(0, angleDepth - 1);
          if (j > i + 2 && angleDepth === 0 && tok.line > typeTokOrEq.line &&
              ![".", ",", "("].includes(bodyTokens[j - 1].text) &&
              tok.text !== "." && tok.text !== "," && tok.text !== "(") {
            break;
          }
          typeText += tok.text;
        }
        declare(nameTok.text, typeText);
      }
    }
  }
  return { declared, ambiguous, body, signature };
}

/**
 * Exclusive end index of the expression starting at `start`:
 * statement boundary (';' or closing bracket at depth 0) or a line
 * break after a complete operand.
 *
 * @param {readonly any[]} tokens
 * @param {number} start
 * @returns {number}
 */
export function exprEndIndex(tokens, start) {
  let depth = 0;
  const startLine = tokens[start]?.line;
  for (let i = start; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.text === "(" || tok.text === "[" || tok.text === "{") depth++;
    else if (tok.text === ")" || tok.text === "]" || tok.text === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (tok.text === ";" && depth === 0) {
      return i;
    }
    // Closing brackets never end the expression by line break: in
    // `Foo(a,\n b) >= 0` the ')' on the later line is still part of it,
    // and a following binary operator on that same later line continues
    // the expression too.
    const isContinuationOp = ["+", "-", "*", "/", "%", "&&", "||", "==", "!=", "<", ">", "<=", ">=", "=", ":=", ",", ".", "(", "&", "|", "^", "<<", ">>"].includes(tok.text);
    if (i > start && depth === 0 && tok.line > startLine && !isContinuationOp && tok.text !== ")" && tok.text !== "]" && tok.text !== "}") {
      const prev = tokens[i - 1];
      if (!["+", "-", "*", "/", "%", "&&", "||", "==", "!=", "<", ">", "<=", ">=", "=", ":=", ",", ".", "("].includes(prev.text)) {
        return i;
      }
    }
  }
  return tokens.length;
}

/**
 * Split a call argument list starting at tokens[openIdx] === "(" into
 * [start, end) token ranges per argument (trailing comma ignored).
 * Returns null when unbalanced.
 *
 * @param {readonly any[]} tokens
 * @param {number} openIdx
 * @returns {Array<{ start: number, end: number }> | null}
 */
export function callArgTokenRanges(tokens, openIdx) {
  const ranges = [];
  let depth = 0;
  let angleDepth = 0;
  let argStart = openIdx + 1;
  for (let j = openIdx; j < tokens.length; j++) {
    const tok = tokens[j];
    const prev = tokens[j - 1];
    if (tok.text === "<" && prev && prev.end === tok.start) angleDepth++;
    else if (tok.text === ">" && angleDepth > 0 && prev && prev.end === tok.start) angleDepth--;
    else if (tok.text === ">>" && angleDepth >= 2 && prev && prev.end === tok.start) angleDepth -= 2;
    if (tok.text === "(" || tok.text === "[" || tok.text === "{") depth++;
    else if (tok.text === ")" || tok.text === "]" || tok.text === "}") {
      depth--;
      if (depth === 0) {
        if (argStart < j && tokens[argStart]) ranges.push({ start: argStart, end: j });
        // Drop a trailing-comma phantom range (argStart at the close).
        return ranges.filter((r) => r.start < r.end);
      }
    } else if (tok.text === "," && depth === 1 && angleDepth === 0) {
      ranges.push({ start: argStart, end: j });
      argStart = j + 1;
    }
  }
  return null;
}
