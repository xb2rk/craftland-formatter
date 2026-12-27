/**
 * @fileoverview VSCode-host composition root.
 *
 * `extension/src/extension.cjs` consumes a flat core object with the v1
 * function signatures (getFileIndex, getMemberCompletions, ...). This
 * adapter owns one WorkspaceIndex, lazily indexes files from disk or
 * editor buffers, and translates every call to the v2 query/service
 * APIs. The host itself only registers providers and maps DTOs.
 *
 * Cancellation accepts a real `AbortSignal` (the host bridges VSCode
 * CancellationTokens into one) or a legacy checker function. When
 * `options.persistPath` is given, the index snapshot is restored lazily
 * (only into an empty index, so unsaved editor buffers always win) and
 * re-saved after warmup and after debounced file updates.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { lexSource } from "../lex/lexer.mjs";
import { parseSource as parseV2 } from "../syntax/parser.mjs";
import { createFileUnit } from "../resolve/project.mjs";
import { extractImportRecords, findAssetsRoot } from "../resolve/imports.mjs";
import { formatConfiguredSource } from "./format-service.mjs";
import { resolveConfig } from "./config.mjs";
import { computeLineHunks } from "./diff.mjs";
import { organizeImports as organizeImportsV2 } from "../format/imports.mjs";
import { lintDocument as lintDocumentV2, lintSource as lintSourceV2 } from "../lint/engine.mjs";
import { extractSymbols as extractSymbolsV2, extractFoldingRanges } from "../symbols/extractor.mjs";
import { WorkspaceIndex } from "../symbols/index.mjs";
import {
  findDefinition,
  getDocumentLinks,
  getFoldingRanges,
  getLocalCompletions,
  getMemberCompletions,
  getSignatureHelp,
  searchWorkspaceSymbols,
} from "../symbols/query.mjs";
import { collectSourceFiles } from "./files.mjs";
import { createIndexStore } from "./index-store.mjs";
import { collectStdlibDirs, editorGenDirForProject, isDirectory, readCorePath } from "./discovery.mjs";

const PERSIST_DEBOUNCE_MS = 1000;
const WARMUP_YIELD_EVERY = 15;
const WORKSPACE_SCAN_TTL_MS = 30000;

/** Stdlib dirs are discovered once (readdir is not free). */
let cachedStdlibDirs = null;
function stdlibDirs() {
  if (cachedStdlibDirs) return cachedStdlibDirs;
  cachedStdlibDirs = collectStdlibDirs();
  return cachedStdlibDirs;
}

/**
 * Normalise a cancellation argument: a real AbortSignal passes through,
 * a legacy checker function gets an `{ aborted }` shim view.
 * @param {unknown} value
 * @returns {{ signal: object | undefined, isCancelled: () => boolean }}
 */
function asCancellation(value) {
  if (value && typeof value === "object" && "aborted" in value) {
    return { signal: value, isCancelled: () => value.aborted === true };
  }
  if (typeof value === "function") {
    return { signal: { get aborted() { return value(); } }, isCancelled: () => value() === true };
  }
  return { signal: undefined, isCancelled: () => false };
}

/**
 * Create the host core object consumed by extension.cjs.
 * @param {{ persistPath?: string }} [options]
 * @returns {object}
 */
export function createExtensionCore(options = {}) {
  const host = {
    exists: (p) => fs.existsSync(p),
    isDirectory,
    assetsRoot: null,
    editorGenDir: null,
    corePath: null,
    stdlibDirs: stdlibDirs(),
  };
  let index = new WorkspaceIndex(host);
  const store = typeof options.persistPath === "string" && options.persistPath
    ? createIndexStore(options.persistPath)
    : null;
  let restoreAttempted = false;
  let persistTimer = null;
  const scannedRoots = new Map(); // root -> last completed scan timestamp

  const readSourceOrNull = (p) => {
    try {
      return fs.readFileSync(p, "utf8");
    } catch {
      return null;
    }
  };

  /** Restore the persisted snapshot once, only into a still-empty index. */
  const maybeRestore = () => {
    if (!store || restoreAttempted || index.entries.size > 0) return;
    restoreAttempted = true;
    try {
      const restored = store.restore(host, readSourceOrNull);
      if (restored && (restored.reused.length > 0 || restored.rebuilt.length > 0)) {
        index = restored.index;
      }
    } catch {
      // Corrupt snapshot: rebuild from sources as usual.
    }
  };

  const persistNow = () => {
    if (!store) return;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    try {
      store.save(index);
    } catch {
      // Persistence is best-effort; never surface cache IO to the editor.
    }
  };

  const schedulePersist = () => {
    if (!store) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(persistNow, PERSIST_DEBOUNCE_MS);
    persistTimer.unref?.();
  };

  const retargetHost = (anchorPath) => {
    if (!anchorPath) return;
    const assetsRoot = findAssetsRoot(anchorPath, isDirectory);
    if (assetsRoot && host.assetsRoot !== assetsRoot) {
      host.assetsRoot = assetsRoot;
      const projectRoot = path.dirname(assetsRoot);
      host.editorGenDir = editorGenDirForProject(projectRoot);
      host.corePath = readCorePath(projectRoot);
    }
  };

  /** Index one file from editor content, or from disk when content is null. */
  const ensureEntry = (filePath, content = null) => {
    if (!filePath) return null;
    retargetHost(filePath);
    maybeRestore();
    if (content !== null && content !== undefined && index.getEntry(filePath)?.source !== content) {
      return index.setFile(filePath, content);
    }
    const existing = index.getEntry(filePath);
    if (existing) return existing;
    try {
      return index.setFile(filePath, fs.readFileSync(filePath, "utf8"));
    } catch {
      return null;
    }
  };

  /** Lazily index direct imports of an entry (v1 getFileIndex parity). */
  const ensureImportsIndexed = (entry) => {
    if (!entry) return;
    for (const imp of entry.imports) {
      const resolved = index.resolveImport(entry.path, imp);
      if (resolved && !index.getEntry(resolved)) ensureEntry(resolved);
    }
  };

  const parseSource = (source, kind = "fcg") => {
    const lexed = lexSource(source);
    const result = parseV2(source, kind, { lexed });
    if (result.tree) result.tree.tokens = lexed.tokens;
    return { ...result, tokens: lexed.tokens };
  };

  const lintUnitFor = (parseResult, sourceText, filePath) => {
    const kind = filePath && filePath.endsWith(".fcc") ? "fcc" : "fcg";
    const tokens = parseResult?.tokens ?? lexSource(sourceText).tokens;
    const tree = parseResult?.tree ?? null;
    if (!tree) return null;
    return {
      path: filePath ?? "",
      source: sourceText,
      kind,
      tokens,
      tree,
      diagnostics: parseResult?.diagnostics ?? [],
      imports: extractImportRecords({ tree, tokens }),
    };
  };

  const workspaceFiles = (startPath) => {
    retargetHost(startPath);
    maybeRestore();
    const root = findAssetsRoot(startPath, isDirectory) ?? startPath;
    return collectSourceFiles(root);
  };

  const indexOneFile = (filePath) => {
    if (index.getEntry(filePath)) return;
    try {
      index.setFile(filePath, fs.readFileSync(filePath, "utf8"));
    } catch {
      // unreadable file: skip, indexing continues
    }
  };

  const indexWorkspace = async (startPath, cancellation = null) => {
    if (!startPath) return false;
    const { isCancelled } = asCancellation(cancellation);
    const files = workspaceFiles(startPath);
    for (let i = 0; i < files.length; i += 1) {
      if (isCancelled()) return false;
      indexOneFile(files[i]);
      if (i % WARMUP_YIELD_EVERY === 0) {
        await new Promise((resolvePromise) => setImmediate(resolvePromise));
      }
    }
    scannedRoots.set(startPath, Date.now());
    return true;
  };

  const indexWorkspaceSync = (startPath, cancellation = null) => {
    if (!startPath) return false;
    const { isCancelled } = asCancellation(cancellation);
    const files = workspaceFiles(startPath);
    for (const file of files) {
      if (isCancelled()) return false;
      indexOneFile(file);
    }
    scannedRoots.set(startPath, Date.now());
    return true;
  };

  return {
    formatConfiguredSource,
    resolveConfig,

    parseSource,

    lintDocument(parseResult, sourceText, options = {}, filePath) {
      const unit = lintUnitFor(parseResult, sourceText, filePath);
      if (!unit) return { diagnostics: [], warningCount: 0, errorCount: 0 };
      ensureEntry(filePath, sourceText);
      ensureImportsIndexed(index.getEntry(filePath));
      return lintDocumentV2(unit, options, index);
    },

    lintSource(sourceText, options = {}, filePath) {
      if (filePath) {
        ensureEntry(filePath, sourceText);
        ensureImportsIndexed(index.getEntry(filePath));
      }
      return lintSourceV2(sourceText, options, filePath, index).lintResult;
    },

    computeLineHunks,

    organizeImports(source, tree, ignored, eol) {
      const tokens = tree?.tokens ?? lexSource(source).tokens;
      return organizeImportsV2(source, tokens, tree, ignored ?? [], eol ?? "\n");
    },

    extractSymbols(tree, kind) {
      void kind;
      const unit = { tree, tokens: tree?.tokens ?? [] };
      return extractSymbolsV2(unit);
    },

    extractFoldingRanges(tree) {
      const unit = { tree, tokens: tree?.tokens ?? [] };
      return extractFoldingRanges(unit);
    },

    getFileIndex(filePath, content = null) {
      return ensureEntry(filePath, content);
    },

    getMemberCompletions(filePath, content, targetAlias, prefix = "") {
      const entry = ensureEntry(filePath, content);
      ensureImportsIndexed(entry);
      return getMemberCompletions(index, filePath, targetAlias, prefix);
    },

    getLocalCompletions(filePath, content, prefix = "") {
      ensureEntry(filePath, content);
      return getLocalCompletions(index, filePath, prefix);
    },

    findDefinition(filePath, content, lineText, characterOffset) {
      const entry = ensureEntry(filePath, content);
      ensureImportsIndexed(entry);
      return findDefinition(index, filePath, lineText, characterOffset);
    },

    getSignatureHelp(filePath, content, lineText, characterOffset) {
      const entry = ensureEntry(filePath, content);
      ensureImportsIndexed(entry);
      return getSignatureHelp(index, filePath, lineText, characterOffset);
    },

    getDocumentLinks(filePath, content = null) {
      ensureEntry(filePath, content);
      return getDocumentLinks(index, filePath);
    },

    getFoldingRanges(filePath, content = null) {
      const entry = ensureEntry(filePath, content);
      return entry?.foldingRanges ?? [];
    },

    searchWorkspaceSymbols(startPath, query, maxResults = 50, cancellation = null) {
      const { signal } = asCancellation(cancellation);
      const lastScan = scannedRoots.get(startPath) ?? 0;
      if (Date.now() - lastScan > WORKSPACE_SCAN_TTL_MS) {
        const completed = indexWorkspaceSync(startPath, cancellation);
        if (!completed) return [];
      }
      return searchWorkspaceSymbols(index, query, { maxResults, signal });
    },

    async warmupWorkspaceIndex(startPath, cancellation = null) {
      const completed = await indexWorkspace(startPath, cancellation);
      if (completed) persistNow();
    },

    /** Flush the persisted snapshot now (host dispose path). */
    persistIndex() {
      persistNow();
    },

    updateFileIndex(filePath, content) {
      if (filePath && typeof content === "string") {
        index.setFile(filePath, content);
        schedulePersist();
      }
    },

    removeFileFromIndex(filePath) {
      index.removeFile(filePath);
      schedulePersist();
    },

    clearIndexCache() {
      index.clear();
      scannedRoots.clear();
      restoreAttempted = false;
    },
  };
}
