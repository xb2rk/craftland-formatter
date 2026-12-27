/**
 * @fileoverview Editor queries over a WorkspaceIndex: document symbols,
 * workspace symbols (Ctrl+T), completions, definition, signature help,
 * folding ranges and document links.
 *
 * Policy (locked with v1 behaviour): same-file local functions/properties
 * are deferred to the official Craftland extension, so definition and
 * signature help return null for them instead of duplicating the peek
 * UI; cross-file member and import jumps are answered here.
 */

const SCORE_EXACT_MATCH = 1000;
const SCORE_PREFIX_MATCH = 500;
const SCORE_EXACT_CASE_MATCH = 250;
const SCORE_SUBSTRING_MATCH = 100;
const BONUS_PRIMARY_DECL = 40;
const BONUS_FUNCTION = 20;
const LENGTH_NORMALIZATION_BASE = 50;
const CANCELLATION_CHECK_INTERVAL = 1000;

const ZERO_RANGE = Object.freeze({ start: 0, end: 0, line: 1, column: 0, endLine: 1, endColumn: 0 });

/**
 * Document-outline symbols for one file.
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} filePath
 * @returns {object[]}
 */
export function getDocumentSymbols(index, filePath) {
  return index.getEntry(filePath)?.symbols ?? [];
}

/**
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} filePath
 * @returns {object[]}
 */
export function getFoldingRanges(index, filePath) {
  return index.getEntry(filePath)?.foldingRanges ?? [];
}

/**
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} filePath
 * @returns {{ range: object, targetFilePath: string }[]}
 */
export function getDocumentLinks(index, filePath) {
  const entry = index.getEntry(filePath);
  if (!entry) return [];
  const links = [];
  for (const imp of entry.imports) {
    const resolved = index.resolveImport(filePath, imp);
    if (resolved) links.push({ range: imp.pathRange, targetFilePath: resolved });
  }
  return links;
}

/**
 * Member completions for `<Alias>.<prefix>` typing.
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} currentPath @param {string} targetAlias @param {string} [prefix]
 * @returns {object[]}
 */
export function getMemberCompletions(index, currentPath, targetAlias, prefix = "") {
  if (!currentPath || !targetAlias) return [];
  const current = index.getEntry(currentPath);
  if (!current) return [];
  const matched = current.imports.find(
    (imp) => imp.alias.toLowerCase() === targetAlias.toLowerCase(),
  );
  if (!matched) return [];
  const resolved = index.resolveImport(currentPath, matched);
  if (!resolved) return [];
  const target = index.getEntry(resolved);
  if (!target) return [];

  const lowerPrefix = prefix.toLowerCase();
  const candidates = target.graphMembers.length > 0 ? target.graphMembers : target.symbols;
  const results = [];
  for (const sym of candidates) {
    if (lowerPrefix && !sym.name.toLowerCase().startsWith(lowerPrefix)) continue;
    results.push({
      label: sym.name,
      kind: sym.kind,
      detail: sym.detail,
      docComment: sym.docComment,
      signature: sym.signature,
      insertSnippet: sym.kind === "Function" ? `${sym.name}($0)` : sym.name,
    });
  }
  return results;
}

/**
 * Local completions: imported aliases only (locals are the official
 * extension's job). @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} currentPath @param {string} [prefix]
 * @returns {object[]}
 */
export function getLocalCompletions(index, currentPath, prefix = "") {
  const current = index.getEntry(currentPath);
  if (!current) return [];
  const lowerPrefix = prefix.toLowerCase();
  const results = [];
  for (const imp of current.imports) {
    if (lowerPrefix && !imp.alias.toLowerCase().startsWith(lowerPrefix)) continue;
    results.push({
      label: imp.alias,
      kind: "Import",
      detail: `import "${imp.path}"`,
      insertSnippet: imp.alias,
    });
  }
  return results;
}

/**
 * Definition under cursor: import paths, aliases, and `Alias.Member`
 * cross-file jumps. Same-file locals deliberately return null (official
 * extension owns them — see module policy).
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} currentPath @param {string} lineText @param {number} characterOffset
 * @returns {{ filePath: string, range: object } | null}
 */
export function findDefinition(index, currentPath, lineText, characterOffset) {
  if (!currentPath || !lineText) return null;
  const current = index.getEntry(currentPath);
  if (!current) return null;

  const importMatch = lineText.match(/import\s+["']([^"']+)["']/);
  if (importMatch) {
    const matchStart = lineText.indexOf(importMatch[0]);
    const matchEnd = matchStart + importMatch[0].length;
    if (characterOffset >= matchStart && characterOffset <= matchEnd) {
      const synthetic = { path: importMatch[1] };
      const resolved = index.resolveImport(currentPath, synthetic);
      if (resolved) return { filePath: resolved, range: { ...ZERO_RANGE } };
    }
  }

  let start = characterOffset;
  while (start > 0 && /[A-Za-z0-9_.]/.test(lineText[start - 1])) start -= 1;
  let end = characterOffset;
  while (end < lineText.length && /[A-Za-z0-9_]/.test(lineText[end])) end += 1;
  const expr = lineText.slice(start, end);
  if (!expr) return null;

  if (expr.includes(".")) {
    const [alias, memberName] = expr.split(".");
    if (alias && memberName) {
      const matched = current.imports.find(
        (imp) => imp.alias.toLowerCase() === alias.toLowerCase(),
      );
      if (matched) {
        const resolved = index.resolveImport(currentPath, matched);
        const target = resolved ? index.getEntry(resolved) : null;
        const sym = target?.flatSymbols.get(memberName);
        if (sym) return { filePath: resolved, range: sym.selectionRange };
      }
    }
  }

  const matchedAlias = current.imports.find(
    (imp) => imp.alias.toLowerCase() === expr.toLowerCase(),
  );
  if (matchedAlias) {
    const resolved = index.resolveImport(currentPath, matchedAlias);
    if (resolved) return { filePath: resolved, range: { ...ZERO_RANGE } };
  }

  return null;
}

/** Split a parameter list on top-level commas (generic-aware). */
function splitTopLevelParams(paramString) {
  const params = [];
  let depth = 0;
  let current = "";
  for (const ch of paramString) {
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      params.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) params.push(current.trim());
  return params.filter(Boolean);
}

/**
 * Signature help for `Alias.Func(` calls (locals deferred to official).
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} currentPath @param {string} lineText @param {number} characterOffset
 * @returns {{ label: string, parameters: string[], activeParameter: number, docComment?: string } | null}
 */
export function getSignatureHelp(index, currentPath, lineText, characterOffset) {
  if (!currentPath || !lineText) return null;
  const lineBefore = lineText.slice(0, characterOffset);
  let depth = 0;
  let commas = 0;
  let openParenIdx = -1;
  for (let i = lineBefore.length - 1; i >= 0; i -= 1) {
    const ch = lineBefore[i];
    if (ch === ")") depth += 1;
    else if (ch === "(") {
      if (depth === 0) { openParenIdx = i; break; }
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      commas += 1;
    }
  }
  if (openParenIdx === -1) return null;

  const expr = lineBefore.slice(0, openParenIdx).trim();
  const match = expr.match(/([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)?)$/);
  if (!match) return null;
  const callee = match[1];
  if (!callee.includes(".")) return null;

  const current = index.getEntry(currentPath);
  if (!current) return null;
  const [alias, funcName] = callee.split(".");
  const matched = current.imports.find(
    (imp) => imp.alias.toLowerCase() === alias.toLowerCase(),
  );
  if (!matched) return null;
  const resolved = index.resolveImport(currentPath, matched);
  const target = resolved ? index.getEntry(resolved) : null;
  const sym = target?.flatSymbols.get(funcName);
  if (!sym || sym.kind !== "Function") return null;

  const paramString = sym.signature?.params ?? "";
  const params = splitTopLevelParams(paramString);
  const retType = sym.signature?.returnType ? ` : ${sym.signature.returnType}` : "";
  return {
    label: `${sym.name}(${paramString})${retType}`,
    parameters: params,
    activeParameter: Math.min(commas, Math.max(0, params.length - 1)),
    docComment: sym.docComment,
  };
}

/**
 * Workspace symbol search (Ctrl+T): ranked exact > prefix > case > substring.
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @param {string} query
 * @param {{ maxResults?: number, signal?: AbortSignal }} [options]
 * @returns {{ name: string, kind: string, containerName: string, filePath: string, range: object }[]}
 */
export function searchWorkspaceSymbols(index, query, options = {}) {
  if (!query || query.trim().length === 0) return [];
  const maxResults = options.maxResults ?? 50;
  const signal = options.signal;
  const list = index.getSymbolList();
  const lowerQuery = query.toLowerCase();
  const scored = [];

  for (let i = 0; i < list.length; i += 1) {
    if (i % CANCELLATION_CHECK_INTERVAL === 0 && signal?.aborted) return [];
    const sym = list[i];
    if (!sym.lowerName.includes(lowerQuery)) continue;

    let score;
    if (sym.lowerName === lowerQuery) {
      score = SCORE_EXACT_MATCH;
    } else if (sym.lowerName.startsWith(lowerQuery)) {
      score = SCORE_PREFIX_MATCH + Math.max(0, LENGTH_NORMALIZATION_BASE - sym.name.length);
    } else if (sym.name.includes(query)) {
      score = SCORE_EXACT_CASE_MATCH + Math.max(0, LENGTH_NORMALIZATION_BASE - sym.name.length);
    } else {
      score = SCORE_SUBSTRING_MATCH + Math.max(0, LENGTH_NORMALIZATION_BASE - sym.name.length);
    }
    if (sym.kind === "Graph" || sym.kind === "Tuple" || sym.kind === "Enum") score += BONUS_PRIMARY_DECL;
    else if (sym.kind === "Function") score += BONUS_FUNCTION;

    scored.push({ sym, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxResults).map(({ sym }) => ({
    name: sym.name,
    kind: sym.kind,
    containerName: sym.containerName,
    filePath: sym.filePath,
    range: sym.range,
  }));
}
