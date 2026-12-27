/**
 * @fileoverview Incremental workspace index over v2 file units.
 *
 * The service layer feeds file contents in (open/change/save events);
 * each `setFile` (re)builds one entry: tolerant unit, symbols, imports,
 * folding ranges. A flattened workspace symbol list is rebuilt lazily
 * after changes (same dirty-flag pattern as v1, but the unit of
 * invalidation is one file, never the whole workspace). Import
 * resolution consults a live basename map, so edges track edits.
 */

import { buildProjectIndex, createFileUnit } from "../resolve/project.mjs";
import { resolveImportPath } from "../resolve/imports.mjs";
import {
  extractDeclarations,
  extractFoldingRanges,
  extractSymbols,
  flattenSymbols,
} from "./extractor.mjs";
import { buildNameTable } from "../resolve/scope.mjs";

/**
 * @typedef {{
 *   path: string, source: string,
 *   unit: import("../resolve/project.mjs").FileUnit,
 *   symbols: object[], imports: object[],
 *   flatSymbols: Map<string, object>, graphMembers: object[],
 *   foldingRanges: object[], declarations: object[], nameTable: object
 * }} FileEntry
 */

/** @param {string} p */
const baseNameOf = (p) => p.split(/[\\/]/).pop().toLowerCase();

export class WorkspaceIndex {
  /** @param {import("../resolve/imports.mjs").ResolveHost} [host] */
  constructor(host = { exists: () => false }) {
    this.entries = new Map();
    /** @type {Map<string, string>} lower basename -> absolute path (live) */
    this.byBasename = new Map();
    /** @type {object[] | null} */
    this.symbolList = null;
    this.host = {
      ...host,
      findByBasename: host.findByBasename ?? ((name) => this.byBasename.get(name.toLowerCase()) ?? null),
    };
  }

  /**
   * Index (or re-index) one file from its current content.
   * @param {string} filePath @param {string} source
   * @returns {FileEntry}
   */
  setFile(filePath, source) {
    const unit = createFileUnit(filePath, source);
    const symbols = extractSymbols(unit);
    const declarations = extractDeclarations(unit);
    const graphNode = symbols.find((s) => s.kind === "Graph");
    const entry = {
      path: filePath,
      source,
      unit,
      symbols,
      imports: unit.imports,
      flatSymbols: flattenSymbols(symbols),
      graphMembers: graphNode?.children ?? [],
      foldingRanges: extractFoldingRanges(unit),
      declarations,
      nameTable: buildNameTable(declarations),
    };
    this.entries.set(filePath, entry);
    this.byBasename.set(baseNameOf(filePath), filePath);
    this.symbolList = null;
    return entry;
  }

  /** @param {string} filePath */
  removeFile(filePath) {
    if (!this.entries.delete(filePath)) return;
    const base = baseNameOf(filePath);
    if (this.byBasename.get(base) === filePath) {
      this.byBasename.delete(base);
      for (const other of this.entries.keys()) {
        if (baseNameOf(other) === base) {
          this.byBasename.set(base, other);
          break;
        }
      }
    }
    this.symbolList = null;
  }

  /** Drop every indexed file. */
  clear() {
    this.entries.clear();
    this.byBasename.clear();
    this.symbolList = null;
  }

  /**
   * @param {string} filePath
   * @returns {FileEntry | null}
   */
  getEntry(filePath) {
    return this.entries.get(filePath) ?? null;
  }

  /** @returns {string[]} Indexed paths in insertion order. */
  paths() {
    return [...this.entries.keys()];
  }

  /**
   * Resolve an import record from a file through this index's live host.
   * @param {string} fromPath @param {{ path: string }} imp
   * @returns {string | null}
   */
  resolveImport(fromPath, imp) {
    return resolveImportPath(fromPath, imp.path, this.host);
  }

  /**
   * Immutable project snapshot for resolve/graphify consumers.
   * @returns {import("../resolve/project.mjs").ProjectIndex}
   */
  snapshot() {
    const units = [...this.entries.values()].map((entry) => entry.unit);
    return buildProjectIndex(units, this.host);
  }

  /**
   * Flattened workspace symbol list (rebuilt lazily after changes).
   * Entries carry lowerName for ranking; query DTOs strip it.
   * @returns {object[]}
   */
  getSymbolList() {
    if (this.symbolList) return this.symbolList;
    const list = [];
    for (const entry of this.entries.values()) {
      for (const sym of entry.flatSymbols.values()) {
        list.push({
          name: sym.name,
          lowerName: sym.name.toLowerCase(),
          kind: sym.kind,
          containerName: sym.parentName ?? entry.path.split(/[\\/]/).pop(),
          filePath: entry.path,
          range: sym.range,
        });
      }
    }
    this.symbolList = list;
    return list;
  }
}
