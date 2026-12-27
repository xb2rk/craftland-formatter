/**
 * @fileoverview Import records and path resolution for the project index.
 *
 * Pure: all filesystem facts come from the injected host
 * `{ exists(absPath), isDirectory(absPath), findByBasename(name), assetsRoot,
 *    editorGenDir, corePath, stdlibDirs }`, which the service layer builds
 * from the real disk. Resolution order mirrors the proven v1 indexer:
 * relative path → sibling → Assets common dirs → basename index →
 * Temp editorGen → fcconfig CorePath → Studio/extension library dirs.
 *
 * @typedef {{
 *   path: string, alias: string,
 *   range: object, pathRange: object, aliasRange?: object
 * }} ImportRecord
 * @typedef {{
 *   exists: (absPath: string) => boolean,
 *   isDirectory?: (absPath: string) => boolean,
 *   findByBasename?: (fileName: string) => string | null,
 *   assetsRoot?: string | null,
 *   editorGenDir?: string | null,
 *   corePath?: string | null,
 *   stdlibDirs?: readonly string[]
 * }} ResolveHost
 */

import { makeRange, tokensInSpan } from "./tokens.mjs";

/**
 * Walk up from a file (or directory) path looking for an `Assets`
 * directory: either a child named Assets or being inside one.
 * @param {string} startPath Absolute file or directory path.
 * @param {(absPath: string) => boolean} isDirectory
 * @returns {string | null}
 */
export function findAssetsRoot(startPath, isDirectory) {
  if (!startPath || typeof isDirectory !== "function") return null;
  let current = startPath;
  // Strip trailing separators (except a root like `C:\`).
  while (current.length > 1 && /[\\/]$/.test(current) && !/^[A-Za-z]:[\\/]$/.test(current)) {
    current = current.slice(0, -1);
  }
  if (!isDirectory(current)) {
    const slash = Math.max(current.lastIndexOf("/"), current.lastIndexOf("\\"));
    if (slash > 0) current = current.slice(0, slash);
  }
  const root = /^[A-Za-z]:/.test(current) ? current.slice(0, 3) : "/";
  while (current && current !== root) {
    const base = current.split(/[\\/]/).pop();
    if (base?.toLowerCase() === "assets") return current;
    const candidate = current.replace(/[\\/]+$/, "") + "/Assets";
    if (isDirectory(candidate)) return candidate;
    const slash = Math.max(current.lastIndexOf("/"), current.lastIndexOf("\\"));
    if (slash < 0) break;
    current = current.slice(0, slash);
  }
  return null;
}

/**
 * @param {string} rawPath
 * @returns {string} File stem alias used when an import has no explicit alias.
 */
function defaultAlias(rawPath) {
  let stem = rawPath.split(/[\\/]/).pop() ?? "";
  stem = stem.replace(/\.(fcg|fcc)$/i, "");
  return stem;
}

/**
 * Regex salvage for imports when the tolerant parse produced no tree
 * (code being typed). Ranges are coarse (line-level) by design.
 * @param {string} source
 * @returns {ImportRecord[]}
 */
export function fallbackExtractImports(source) {
  const records = [];
  const regex = /import\s+["']([^"']+)["'](?:\s+as\s+([A-Za-z0-9_]+))?/g;
  let match;
  while ((match = regex.exec(source)) !== null) {
    const rawPath = match[1];
    records.push({
      path: rawPath,
      alias: match[2] ?? defaultAlias(rawPath),
      range: { start: match.index, end: match.index + match[0].length, line: 1, column: 0, endLine: 1, endColumn: 0 },
      pathRange: { start: match.index, end: match.index + match[0].length, line: 1, column: 0, endLine: 1, endColumn: 0 },
    });
  }
  return records;
}

/**
 * Extract import records from a file unit's AST.
 * @param {{ tree: object | null, tokens: readonly import("../lex/tokens.mjs").Token[] }} unit
 * @returns {ImportRecord[]}
 */
export function extractImportRecords(unit) {
  if (!unit?.tree) return [];
  const records = [];
  for (const node of unit.tree.children) {
    if (node.kind !== "Import") continue;
    const nodeTokens = tokensInSpan(unit.tokens, node.start, node.end, true);
    const pathToken = nodeTokens.find((t) =>
      t.kind === "INTERPRETED_STRING_LIT" || t.kind === "RAW_STRING_LIT");
    if (!pathToken) continue;
    const rawPath = pathToken.text.slice(1, -1);
    const asIndex = nodeTokens.findIndex((t) => t.text === "as");
    const aliasToken = asIndex >= 0 ? nodeTokens[asIndex + 1] : undefined;
    records.push({
      path: rawPath,
      alias: aliasToken ? aliasToken.text : defaultAlias(rawPath),
      range: makeRange(nodeTokens[0], nodeTokens.at(-1)),
      pathRange: makeRange(pathToken),
      aliasRange: aliasToken ? makeRange(aliasToken) : undefined,
    });
  }
  return records;
}

/** Join a directory and a file name with the same separator the dir uses. */
function joinPath(dir, name) {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
}

/** @param {string} p */
function dirOf(p) {
  const slash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return slash > 0 ? p.slice(0, slash) : p;
}

/** @param {string} p */
function baseOf(p) {
  const slash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return slash >= 0 ? p.slice(slash + 1) : p;
}

/**
 * Resolve an import path string to an absolute path via the host, or null.
 * @param {string} currentFilePath Absolute path of the importing file.
 * @param {string} rawImportPath Path as written in the import.
 * @param {ResolveHost} host
 * @returns {string | null}
 */
export function resolveImportPath(currentFilePath, rawImportPath, host) {
  if (!rawImportPath || !currentFilePath || !host?.exists) return null;
  const currentDir = dirOf(currentFilePath);
  const baseName = baseOf(rawImportPath);

  // 1. Explicit relative path from the importing file's directory.
  if (/^\.\.?[\\/]/.test(rawImportPath)) {
    const sep = currentDir.includes("\\") ? "\\" : "/";
    const raw = sep === "\\" ? rawImportPath.replaceAll("/", "\\") : rawImportPath;
    const normalized = normalizeAbs(currentDir.replace(/[\\/]+$/, "") + sep + raw);
    if (host.exists(normalized)) return normalized;
  }

  // 2. Sibling file with the same basename.
  const sibling = joinPath(currentDir, baseName);
  if (host.exists(sibling)) return sibling;

  // 2b. Host basename index (the project index knows where files live
  // even without an Assets root on this machine layout).
  if (typeof host.findByBasename === "function") {
    const found = host.findByBasename(baseName);
    if (found) return found;
  }

  // 3. Assets-relative search (common dirs, then editorGen/CorePath).
  const assetsRoot = host.assetsRoot ?? null;
  if (assetsRoot) {
    const commonSubs = [
      joinPath(joinPath(assetsRoot, "Scripts"), "Contracts"),
      joinPath(joinPath(assetsRoot, "Scripts"), "Utils"),
      joinPath(joinPath(assetsRoot, "Scripts"), "Core"),
      joinPath(joinPath(assetsRoot, "Scripts"), "Components"),
      joinPath(assetsRoot, "Scripts"),
      assetsRoot,
    ];
    for (const sub of commonSubs) {
      const candidate = joinPath(sub, baseName);
      if (host.exists(candidate)) return candidate;
    }
    if (host.editorGenDir) {
      const candidate = joinPath(host.editorGenDir, baseName);
      if (host.exists(candidate)) return candidate;
    }
    if (host.corePath) {
      const candidate = joinPath(host.corePath, baseName);
      if (host.exists(candidate)) return candidate;
    }
  }

  // 4. Studio / extension library directories (service-ordered, newest first).
  for (const dir of host.stdlibDirs ?? []) {
    const candidate = joinPath(dir, baseName);
    if (host.exists(candidate)) return candidate;
  }

  return null;
}

/** Collapse `.`/`..`/duplicate separators in an absolute-ish path string. */
function normalizeAbs(p) {
  const sep = p.includes("\\") ? "\\" : "/";
  const drive = /^[A-Za-z]:/.test(p) ? p.slice(0, 2) : "";
  const rest = drive ? p.slice(2) : p;
  const absolute = rest.startsWith(sep);
  const parts = [];
  for (const segment of rest.split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return drive + (absolute ? sep : "") + parts.join(sep);
}
