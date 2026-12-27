/**
 * @fileoverview Token-scope helpers shared by the semantic lint rules.
 *
 * A lite resolver over file units: own symbols from the extractor,
 * imported scope through the workspace index (never the disk — the
 * engine receives an index or stays silent), signature parsing from
 * tokens, literal classification, target-chain resolution and the
 * probe-proven expression inference subset. Behaviour mirrors the v1
 * checker scope; rules built on it keep their tier severities.
 */

import { extractSymbols, flattenSymbols } from "../symbols/extractor.mjs";
import { FOUNDATIONAL_TYPE_NAMES, isFoundationalType } from "../resolve/foundational.mjs";
import { tokensInSpan } from "../resolve/tokens.mjs";

export const BUILTIN_GENERIC_TYPES = new Set(["List", "Map"]);
export const SCALAR_TYPES = new Set([
  "int", "int64", "float", "string", "bool", "object", "LocString",
]);
export const ALWAYS_KNOWN_TYPES = new Set([...SCALAR_TYPES, ...BUILTIN_GENERIC_TYPES]);

const TYPE_SYMBOL_KINDS = new Set(["Tuple", "Component", "Enum", "Graph", "Define", "Alias"]);

/** @param {import("./project.mjs").FileUnit} unit @returns {object[]} syntax-channel tokens */
export function syntaxTokensOf(unit) {
  return unit.tokens.filter((t) => t.channel === "syntax");
}

/**
 * Syntax tokens inside [start, end].
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} start @param {number} end
 */
export function tokensInRange(tokens, start, end) {
  return tokensInSpan(tokens, start, end, true);
}

/** @param {object} ctx @returns {object[]} own-file symbols (cached on ctx) */
export function ownSymbols(ctx) {
  if (!ctx._ownSymbols) ctx._ownSymbols = ctx.unit?.tree ? extractSymbols(ctx.unit) : [];
  return ctx._ownSymbols;
}

/** @param {object} ctx @returns {Map<string, object>} */
export function ownFlatSymbols(ctx) {
  if (!ctx._ownFlat) ctx._ownFlat = flattenSymbols(ownSymbols(ctx));
  return ctx._ownFlat;
}

/**
 * Import bindings of the linted file: alias (or from-member) -> raw path.
 * @param {object} ctx
 * @returns {{ binding: string, rawPath: string, token: object | null }[]}
 */
export function importBindings(ctx) {
  const unit = ctx.unit;
  if (!unit?.tree) return [];
  const importNodes = unit.tree.children.filter((n) => n.kind === "Import");
  return unit.imports.map((imp, index) => {
    let token = null;
    const node = importNodes[index];
    if (imp.aliasRange) {
      token = unit.tokens.find((t) => t.start === imp.aliasRange.start) ?? null;
    }
    if (!token && node) {
      const toks = tokensInRange(syntaxTokensOf(unit), node.start, node.end);
      token = toks[1] ?? null;
    }
    return { binding: imp.alias, rawPath: imp.path, token };
  });
}

function mergeSymbolsIntoScope(scope, symbols, binding) {
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      if (TYPE_SYMBOL_KINDS.has(node.kind)) scope.typeNames.add(node.name);
      if ((node.kind === "Function" || node.kind === "EventListener") && node.signature) {
        const qualified = binding ? `${binding}.${node.name}` : node.name;
        if (!scope.signatures.has(qualified)) scope.signatures.set(qualified, node.signature);
      }
      walk(node.children);
    }
  };
  walk(symbols);
  for (const name of flattenSymbols(symbols).keys()) scope.exportedNames.add(name);
  collectMemberTypesFromTree(symbols, scope.memberTypes);
}

/**
 * Cross-file scope through the workspace index. Without an index (or a
 * file path), every binding is unresolved and callers stay silent —
 * the headless rule.
 * @param {object} ctx Lint context with { unit, filePath, index }
 * @returns {{
 *   byAlias: Map<string, { rawPath: string, entry: object | null }>,
 *   exportedNames: Set<string>, typeNames: Set<string>,
 *   signatures: Map<string, { params: string, returnType: string }>,
 *   unresolvedImports: string[],
 *   memberTypes: Map<string, Map<string, string>>,
 *   foundationalResolved: boolean
 * }}
 */
export function importedScope(ctx) {
  if (ctx._importedScope) return ctx._importedScope;
  const byAlias = new Map();
  const exportedNames = new Set();
  const typeNames = new Set([...ALWAYS_KNOWN_TYPES, ...FOUNDATIONAL_TYPE_NAMES]);
  const signatures = new Map();
  const memberTypes = new Map();
  const unresolvedImports = [];
  const scope = { byAlias, exportedNames, typeNames, signatures, unresolvedImports, memberTypes, foundationalResolved: false };

  const bindings = importBindings(ctx);
  const index = ctx.index ?? null;
  if (!ctx.filePath || !index) {
    for (const { binding, rawPath } of bindings) {
      byAlias.set(binding, { rawPath, entry: null });
      unresolvedImports.push(binding);
    }
    ctx._importedScope = scope;
    return scope;
  }

  const entryFor = (rawPath) => {
    const resolved = index.resolveImport(ctx.filePath, { path: rawPath });
    return resolved ? index.getEntry(resolved) : null;
  };

  for (const { binding, rawPath } of bindings) {
    const entry = rawPath ? entryFor(rawPath) : null;
    byAlias.set(binding, { rawPath, entry });
    if (!entry) {
      unresolvedImports.push(binding);
      continue;
    }
    mergeSymbolsIntoScope(scope, entry.symbols, binding);
  }

  for (const baseName of ["StdLibrary.fcc", "EditorGenLib.fcc"]) {
    const entry = entryFor(baseName);
    if (!entry) continue;
    scope.foundationalResolved = true;
    mergeSymbolsIntoScope(scope, entry.symbols, null);
  }

  ctx._importedScope = scope;
  return scope;
}

/**
 * Collect Tuple/Component/Graph field types into type -> field -> type.
 * @param {readonly object[]} nodes Symbol DTOs from the extractor.
 * @param {Map<string, Map<string, string>>} memberTypes
 */
export function collectMemberTypesFromTree(nodes, memberTypes) {
  for (const node of nodes ?? []) {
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

/** @param {string} params @returns {number} top-level param count or -1 */
export function countSignatureParams(params) {
  if (!params || !params.trim()) return 0;
  const split = splitTopLevelParamsString(params);
  return split === null ? -1 : split.length;
}

/**
 * Required/total counts for a signature params string (defaults optional).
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
    for (let i = 0; i < part.length; i += 1) {
      const ch = part[i];
      if (ch === "<" || ch === "(" || ch === "[" || ch === "{") d += 1;
      else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") d -= 1;
      else if (ch === "=" && d === 0 && part[i + 1] !== "=" && part[i - 1] !== "!" && part[i - 1] !== "<" && part[i - 1] !== ">") {
        hasDefault = true;
      }
    }
    if (!hasDefault) required += 1;
  }
  return { required, total: split.length };
}

/**
 * Split a params string on top-level commas; null when unbalanced.
 * @param {string} params
 * @returns {string[] | null}
 */
export function splitTopLevelParamsString(params) {
  const split = [""];
  let depth = 0;
  for (const ch of params ?? "") {
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") depth -= 1;
    if (ch === "," && depth === 0) split.push("");
    else split[split.length - 1] += ch;
  }
  return depth === 0 ? split : null;
}

/**
 * Declared type (generic base) of one signature parameter part.
 * @param {string} part e.g. "hp int", "out var value int"
 * @returns {string | null}
 */
export function signatureParamType(part) {
  const words = part.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  let type = words[1];
  if (words[0] === "out") type = words[1] === "var" ? words[3] : words[2];
  if (!type) return null;
  return type.split("<")[0] || null;
}

/**
 * Parse (name, type, tokens) triples from Signature-node tokens.
 * @param {readonly import("../lex/tokens.mjs").Token[]} sigTokens
 * @returns {{ name: string, type: string, nameToken: object, typeToken: object }[]}
 */
export function parseSignatureParams(sigTokens) {
  const openIdx = sigTokens.findIndex((t) => t.text === "(");
  if (openIdx < 0) return [];
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < sigTokens.length; i += 1) {
    if (sigTokens[i].text === "(") depth += 1;
    else if (sigTokens[i].text === ")") {
      depth -= 1;
      if (depth === 0) { closeIdx = i; break; }
    }
  }
  if (closeIdx < 0) return [];
  const parts = [[]];
  let d = 0;
  for (const tok of sigTokens.slice(openIdx + 1, closeIdx)) {
    if (tok.text === "<" || tok.text === "(" || tok.text === "[" || tok.text === "{") d += 1;
    else if (tok.text === ">" || tok.text === ")" || tok.text === "]" || tok.text === "}") d -= 1;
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
 * Classify a literal at token index i (optional leading sign).
 * @returns {"int" | "float" | "string" | "bool" | null}
 */
export function literalKindAt(tokens, i) {
  let tok = tokens[i];
  if (!tok) return null;
  if (tok.text === "-" || tok.text === "+") {
    tok = tokens[i + 1];
    if (!tok) return null;
  }
  if (tok.kind === "INTERPRETED_STRING_LIT" || tok.kind === "RAW_STRING_LIT" ||
      tok.text.startsWith('"') || tok.text.startsWith("`")) {
    return "string";
  }
  if (tok.text === "true" || tok.text === "false") return "bool";
  if (/^0[xX][0-9a-fA-F_]+$/.test(tok.text) || /^\d+$/.test(tok.text)) return "int";
  if (/^(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(tok.text) && /[.eE]/.test(tok.text)) return "float";
  return null;
}

/**
 * Scalar compatibility: numeric literals coerce into string targets
 * (probe-verified); string into numeric does not.
 * @param {string} declaredType @param {string} literalKind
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
      return literalKind === "string" || literalKind === "int" || literalKind === "float";
    case "bool":
      return literalKind === "bool";
    default:
      return true;
  }
}

/**
 * Element type of List<T>/Map<K,V> type strings.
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
 * Index of the token matching the opener at openIdx, or -1.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} openIdx @param {string} openText @param {string} closeText
 * @returns {number}
 */
export function findMatchingToken(tokens, openIdx, openText, closeText) {
  let depth = 0;
  for (let j = openIdx; j < tokens.length; j += 1) {
    if (tokens[j].text === openText) depth += 1;
    else if (tokens[j].text === closeText) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/**
 * Resolve an assignment-target chain ([...] indexes, .field members).
 * @returns {{ type: string, nextIdx: number, lastKind: string, lastFieldToken: object | null } | null}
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
      segments += 1;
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
      segments += 1;
      continue;
    }
    break;
  }
  return segments === 0 ? null : { type, nextIdx: idx, lastKind, lastFieldToken };
}

/** @param {string} typeStr @returns {string | null} base name without qualifier/generics */
export function baseTypeName(typeStr) {
  if (!typeStr) return null;
  const trimmed = String(typeStr).trim();
  const angle = trimmed.indexOf("<");
  const base = angle >= 0 ? trimmed.slice(0, angle).trim() : trimmed;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).trim() : base;
}

/**
 * Exclusive end index of the expression starting at `start`:
 * statement boundary or a line break after a complete operand.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} start
 * @returns {number}
 */
export function exprEndIndex(tokens, start) {
  let depth = 0;
  const startLine = tokens[start]?.line;
  const continuation = new Set([
    "+", "-", "*", "/", "%", "&&", "||", "==", "!=", "<", ">", "<=", ">=",
    "=", ":=", ",", ".", "(", "&", "|", "^",
  ]);
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.text === "(" || tok.text === "[" || tok.text === "{") depth += 1;
    else if (tok.text === ")" || tok.text === "]" || tok.text === "}") {
      if (depth === 0) return i;
      depth -= 1;
    } else if (tok.text === ";" && depth === 0) {
      return i;
    }
    const isShiftPair = (tok.text === "<" || tok.text === ">") &&
      tokens[i + 1]?.text === tok.text && tok.end === tokens[i + 1].start;
    const isContinuationOp = continuation.has(tok.text) || isShiftPair;
    if (i > start && depth === 0 && tok.line > startLine && !isContinuationOp &&
        tok.text !== ")" && tok.text !== "]" && tok.text !== "}") {
      const prev = tokens[i - 1];
      if (!continuation.has(prev.text) && prev.text !== "(") return i;
    }
  }
  return tokens.length;
}

/**
 * Split a call argument list at tokens[openIdx] === "(" into token ranges.
 * @returns {Array<{ start: number, end: number }> | null}
 */
export function callArgTokenRanges(tokens, openIdx) {
  const ranges = [];
  let depth = 0;
  let angleDepth = 0;
  let argStart = openIdx + 1;
  for (let j = openIdx; j < tokens.length; j += 1) {
    const tok = tokens[j];
    const prev = tokens[j - 1];
    if (tok.text === "<" && prev && prev.end === tok.start) angleDepth += 1;
    else if (tok.text === ">" && angleDepth > 0 && prev && prev.end === tok.start) angleDepth -= 1;
    if (tok.text === "(" || tok.text === "[" || tok.text === "{") depth += 1;
    else if (tok.text === ")" || tok.text === "]" || tok.text === "}") {
      depth -= 1;
      if (depth === 0) {
        if (argStart < j && tokens[argStart]) ranges.push({ start: argStart, end: j });
        return ranges.filter((r) => r.start < r.end);
      }
    } else if (tok.text === "," && depth === 1 && angleDepth === 0) {
      ranges.push({ start: argStart, end: j });
      argStart = j + 1;
    }
  }
  return null;
}

/**
 * Declared-name map for one function: parameters plus body `var`s
 * (explicit types, or literal-inferred). Conflicting names are ambiguous.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens syntax tokens
 * @param {object} fnNode Function/AnonymousFunction/EventListener node
 * @returns {{ declared: Map<string, string>, ambiguous: Set<string>, body: object | null, signature: object | null }}
 */
export function collectFunctionDeclared(tokens, fnNode) {
  const signature = fnNode.children.find((c) => c.kind === "Signature") ?? null;
  const body = fnNode.children.find((c) => c.kind === "CodeBlock") ?? null;
  const declared = new Map();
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
    for (let i = 0; i < bodyTokens.length; i += 1) {
      if (bodyTokens[i].text !== "var") continue;
      const nameTok = bodyTokens[i + 1];
      const typeTokOrEq = bodyTokens[i + 2];
      if (!nameTok || nameTok.kind !== "IDENTIFIER") continue;
      if (typeTokOrEq?.text === "=") {
        const kind = literalKindAt(bodyTokens, i + 3);
        if (kind) declare(nameTok.text, kind);
      } else if (typeTokOrEq && /^[A-Za-z_][A-Za-z0-9_]*$/.test(typeTokOrEq.text)) {
        let typeText = "";
        let angleDepth = 0;
        for (let j = i + 2; j < bodyTokens.length; j += 1) {
          const tok = bodyTokens[j];
          if (tok.text === "=" && angleDepth === 0) break;
          if (tok.text === ";") break;
          if (tok.text === "<") angleDepth += 1;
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
 * Expression type inference over a token slice (probe-proven subset):
 * literals, declared identifiers, member/index chains, casts, resolved
 * calls, unary/binary with left-driven typing. Unknown stays null.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} start @param {number} end exclusive
 * @param {{ declared: Map<string, string>, memberTypes: Map<string, Map<string, string>>,
 *           signaturesQualified: Map<string, object>, signaturesBare: Map<string, object> }} env
 * @returns {{ type: string | null, issues: { token: object, message: string }[] }}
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
      pos += 1;
      const inner = parseComparison();
      if (peek()?.text === ")") pos += 1;
      return inner;
    }
    if (tok.text === "-" || tok.text === "+") {
      const signTok = tok;
      pos += 1;
      const operand = parsePrimary();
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
      pos += 1;
      return { type: kind, first };
    }
    if (tok.kind === "IDENTIFIER") {
      pos += 1;
      return { type: env.declared.get(tok.text) ?? null, first, rootName: tok.text };
    }
    pos += 1;
    return { type: null, first };
  }

  function skipBalancedAngles() {
    let angle = 0;
    while (pos < end) {
      const t = tokens[pos].text;
      pos += 1;
      if (t === "<") angle += 1;
      else if (t === ">" || t === ">>") angle -= t === ">>" ? 2 : 1;
      if (angle <= 0) break;
    }
  }

  function skipBalancedParens() {
    if (peek()?.text !== "(") return;
    let depth = 0;
    while (pos < end) {
      const t = tokens[pos].text;
      pos += 1;
      if (t === "(") depth += 1;
      else if (t === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
  }

  function consumeCallArgs() {
    if (peek()?.text !== "(") return;
    pos += 1;
    let depth = 1;
    while (pos < end && depth > 0) {
      const before = pos;
      parseComparison();
      if (pos === before) pos += 1;
      if (peek()?.text === ",") pos += 1;
      else if (peek()?.text === ")") { pos += 1; depth = 0; }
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

  function parsePostfix() {
    let node = parsePrimary();
    let chain = node.rootName ?? null;
    while (pos < end) {
      const tok = peek();
      if (tok?.text === "<" && pos > start && tokens[pos - 1].end === tok.start) {
        skipBalancedAngles();
        chain = null;
        continue;
      }
      if (tok?.text === "as") {
        pos += 1;
        const typeParts = [];
        while (pos < end && (peek()?.kind === "IDENTIFIER" || peek()?.text === ".")) {
          typeParts.push(peek().text);
          pos += 1;
          if (peek()?.text === "<") {
            let angle = 0;
            while (pos < end) {
              const t = tokens[pos].text;
              typeParts.push(t);
              pos += 1;
              if (t === "<") angle += 1;
              else if (t === ">") angle -= 1;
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
          const qualified = chain ? `${chain}.${memberTok.text}` : memberTok.text;
          const signature = env.signaturesQualified.get(qualified);
          if (!signature) {
            pos += 2;
            skipBalancedParens();
            node = { type: null, first: node.first };
            chain = null;
            continue;
          }
          pos += 2;
          consumeCallArgs();
          node = { type: signature.returnType || null, first: node.first };
          chain = null;
          continue;
        }
        pos += 2;
        const base = baseTypeName(node.type);
        const fieldType = base ? env.memberTypes.get(base)?.get(memberTok.text) : undefined;
        node = { type: fieldType ?? null, first: node.first };
        chain = null;
        continue;
      }
      if (tok?.text === "[") {
        pos += 1;
        parseComparison();
        if (peek()?.text === "]") pos += 1;
        node = { type: indexElementType(node.type), first: node.first };
        chain = null;
        continue;
      }
      if (tok?.text === "(") {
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
    return { type: "bool", first };
  }

  function parseMultiplicative() {
    let left = parsePostfix();
    while (pos < end && (peek()?.text === "*" || peek()?.text === "/")) {
      const op = peek();
      pos += 1;
      const right = parsePostfix();
      left = combineBinary(left, op, right);
    }
    return left;
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    while (pos < end) {
      const text = peek()?.text ?? "";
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
      pos += 1;
      const right = parseMultiplicative();
      left = combineBinary(left, op, right);
    }
    return left;
  }

  function parseComparison() {
    let left = parseAdditive();
    while (pos < end && ["==", "!=", "<", ">", "<=", ">=", "&&", "||"].includes(peek()?.text ?? "")) {
      const op = peek();
      pos += 1;
      const right = parseAdditive();
      left = combineBinary(left, op, right);
    }
    return left;
  }

  const result = parseComparison();
  return { type: result.type, issues };
}

export { isFoundationalType };
