/**
 * @fileoverview Persisted workspace index (pure data, no IO).
 *
 * Snapshot format v1: per file { path, hash, symbols, imports,
 * foldingRanges, declarations(light) }. Restore reuses entries whose
 * content hash still matches and rebuilds the rest through the normal
 * setFile path — a stale or corrupt snapshot can never poison queries,
 * it only costs a reparse. Restored entries have no AST unit (queries
 * that need tokens build a fresh index from sources instead).
 */

import { createHash } from "node:crypto";
import { WorkspaceIndex } from "./index.mjs";
import { flattenSymbols } from "./extractor.mjs";
import { buildNameTable } from "../resolve/scope.mjs";

export const INDEX_SNAPSHOT_VERSION = 1;

/**
 * @param {string} source
 * @returns {string} Hex SHA-256 of the source text.
 */
export function hashSource(source) {
  return createHash("sha256").update(source, "utf8").digest("hex");
}

/**
 * @param {import("./index.mjs").WorkspaceIndex} index
 * @returns {object} JSON-safe snapshot.
 */
export function serializeIndex(index) {
  const files = [];
  for (const entry of index.entries.values()) {
    files.push({
      path: entry.path,
      hash: hashSource(entry.source),
      symbols: entry.symbols,
      imports: entry.imports,
      foldingRanges: entry.foldingRanges,
      declarations: entry.declarations.map((d) => ({
        name: d.name,
        symbolKind: d.symbolKind,
        parentName: d.parentName,
        children: d.children.map((c) => ({
          name: c.name, symbolKind: c.symbolKind, parentName: c.parentName, children: [],
        })),
      })),
    });
  }
  return { version: INDEX_SNAPSHOT_VERSION, files };
}

/**
 * @param {unknown} data Parsed snapshot JSON (any shape; validated here).
 * @returns {boolean}
 */
export function isValidSnapshot(data) {
  return data !== null && typeof data === "object" &&
    data.version === INDEX_SNAPSHOT_VERSION && Array.isArray(data.files);
}

/**
 * Rebuild a WorkspaceIndex from a snapshot. `getSource(path)` returns the
 * current file content or null when the file is gone.
 * @param {object} data Snapshot previously produced by serializeIndex.
 * @param {import("../resolve/imports.mjs").ResolveHost} host
 * @param {(path: string) => string | null} getSource
 * @returns {{ index: import("./index.mjs").WorkspaceIndex, reused: string[], rebuilt: string[], dropped: string[] }}
 */
export function restoreIndex(data, host, getSource) {
  const index = new WorkspaceIndex(host);
  const reused = [];
  const rebuilt = [];
  const dropped = [];
  if (!isValidSnapshot(data)) return { index, reused, rebuilt, dropped };

  for (const file of data.files) {
    if (!file || typeof file.path !== "string") continue;
    const current = getSource(file.path);
    if (current === null || current === undefined) {
      dropped.push(file.path);
      continue;
    }
    if (hashSource(current) === file.hash && Array.isArray(file.symbols)) {
      const symbols = file.symbols;
      const declarations = (file.declarations ?? []).map((d) => ({
        name: d.name,
        symbolKind: d.symbolKind,
        parentName: d.parentName,
        node: null,
        nameToken: null,
        children: (d.children ?? []).map((c) => ({
          name: c.name, symbolKind: c.symbolKind, parentName: c.parentName,
          node: null, nameToken: null, children: [],
        })),
      }));
      const graphNode = symbols.find((s) => s.kind === "Graph");
      index.entries.set(file.path, {
        path: file.path,
        source: current,
        unit: null,
        symbols,
        imports: Array.isArray(file.imports) ? file.imports : [],
        flatSymbols: flattenSymbols(symbols),
        graphMembers: graphNode?.children ?? [],
        foldingRanges: Array.isArray(file.foldingRanges) ? file.foldingRanges : [],
        declarations,
        nameTable: buildNameTable(declarations),
      });
      index.byBasename.set(file.path.split(/[\\/]/).pop().toLowerCase(), file.path);
      reused.push(file.path);
    } else {
      index.setFile(file.path, current);
      rebuilt.push(file.path);
    }
  }
  index.symbolList = null;
  return { index, reused, rebuilt, dropped };
}
