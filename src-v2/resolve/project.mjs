/**
 * @fileoverview File units and the immutable project index.
 *
 * A FileUnit is the lexed+tolerant-parsed form of one source file plus its
 * import records. buildProjectIndex links units through resolved imports
 * (via the injected host) into an immutable snapshot that symbols/lint/
 * graphify queries consume without touching disk. Incremental updates
 * live in the symbols workspace index, which rebuilds units per change.
 */

import { lexSource } from "../lex/lexer.mjs";
import { parseSource } from "../syntax/parser.mjs";
import {
  extractImportRecords,
  fallbackExtractImports,
  findAssetsRoot,
  resolveImportPath,
} from "./imports.mjs";

/**
 * @typedef {{
 *   path: string, source: string, kind: "fcg" | "fcc",
 *   tokens: readonly import("../lex/tokens.mjs").Token[],
 *   tree: import("../syntax/ast.mjs").SyntaxNode | null,
 *   diagnostics: object[],
 *   imports: import("./imports.mjs").ImportRecord[]
 * }} FileUnit
 */

/**
 * @param {string} filePath
 * @returns {"fcg" | "fcc"}
 */
export function kindOfPath(filePath) {
  return /\.fcc$/i.test(filePath) ? "fcc" : "fcg";
}

/**
 * Build one file unit from source text (tolerant parse; never throws on
 * malformed FC — diagnostics carry the failure, imports fall back to the
 * regex salvage so editor queries keep working while typing).
 * @param {string} filePath
 * @param {string} source
 * @returns {FileUnit}
 */
export function createFileUnit(filePath, source) {
  const kind = kindOfPath(filePath);
  const lexed = lexSource(source);
  const parsed = parseSource(source, kind, { tolerant: true, lexed });
  let imports = parsed.tree ? extractImportRecords({ tree: parsed.tree, tokens: lexed.tokens }) : [];
  if (imports.length === 0) imports = fallbackExtractImports(source);
  return {
    path: filePath,
    source,
    kind,
    tokens: lexed.tokens,
    tree: parsed.tree,
    diagnostics: parsed.diagnostics,
    imports,
  };
}

/**
 * @typedef {{
 *   files: Map<string, FileUnit>,
 *   byBasename: Map<string, string>,
 *   host: object,
 *   resolveImport: (fromPath: string, imp: { path: string }) => string | null
 * }} ProjectIndex
 */

/**
 * Build an immutable project index (import edges resolved through host).
 * @param {readonly FileUnit[]} units
 * @param {import("./imports.mjs").ResolveHost} host
 * @returns {ProjectIndex}
 */
export function buildProjectIndex(units, host) {
  const files = new Map();
  const byBasename = new Map();
  for (const unit of units) {
    files.set(unit.path, unit);
    byBasename.set(unit.path.split(/[\\/]/).pop().toLowerCase(), unit.path);
  }

  const effectiveHost = { ...host };
  if (effectiveHost.assetsRoot == null && typeof host.isDirectory === "function" && units.length > 0) {
    effectiveHost.assetsRoot = findAssetsRoot(units[0].path, host.isDirectory);
  }
  if (typeof effectiveHost.findByBasename !== "function") {
    effectiveHost.findByBasename = (name) => byBasename.get(name.toLowerCase()) ?? null;
  }

  const resolveImport = (fromPath, imp) => resolveImportPath(fromPath, imp.path, effectiveHost);

  return { files, byBasename, host: effectiveHost, resolveImport };
}
