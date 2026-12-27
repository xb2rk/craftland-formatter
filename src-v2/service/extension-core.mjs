/**
 * @fileoverview VSCode-host core adapter (compatibility facade).
 *
 * `extension/src/extension.cjs` consumes a flat core object with the v1
 * function signatures (getFileIndex, getMemberCompletions, ...). This
 * adapter owns one WorkspaceIndex, lazily indexes files from disk or
 * editor buffers, and translates every call to the v2 query/service
 * APIs. The host itself only registers providers and maps DTOs.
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

/** @param {string} p @returns {boolean} */
function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Stdlib dirs are discovered once (readdir is not free). */
let cachedStdlibDirs = null;
function stdlibDirs() {
  if (cachedStdlibDirs) return cachedStdlibDirs;
  const dirs = [];
  const localAppData = process.env.LOCALAPPDATA || "";
  if (localAppData) {
    dirs.push(path.join(
      localAppData, "Programs", "Craftland Studio", "resources",
      "LocalData", "Utilities", "UGCLanguage", "release",
    ));
  }
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const prefix = "craftlandstudio.ffugclanguage-";
  const found = [];
  if (home) {
    for (const editor of [".vscode", ".vscode-insiders"]) {
      const root = path.join(home, editor, "extensions");
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith(prefix)) {
          found.push(path.join(root, entry.name));
        }
      }
    }
  }
  found.sort((a, b) => {
    const pa = path.basename(a).slice(prefix.length).split(".").map(Number);
    const pb = path.basename(b).slice(prefix.length).split(".").map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      const diff = (pb[i] || 0) - (pa[i] || 0);
      if (diff) return diff;
    }
    return 0;
  });
  for (const dir of found) dirs.push(path.join(dir, "library", "release"));
  cachedStdlibDirs = dirs.filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
  return cachedStdlibDirs;
}

/**
 * Create the host core object consumed by extension.cjs.
 * @returns {object}
 */
export function createExtensionCore() {
  const host = {
    exists: (p) => fs.existsSync(p),
    isDirectory,
    assetsRoot: null,
    editorGenDir: null,
    corePath: null,
    stdlibDirs: stdlibDirs(),
  };
  const index = new WorkspaceIndex(host);

  const retargetHost = (anchorPath) => {
    if (!anchorPath) return;
    const assetsRoot = findAssetsRoot(anchorPath, isDirectory);
    if (assetsRoot && host.assetsRoot !== assetsRoot) {
      host.assetsRoot = assetsRoot;
      const projectRoot = path.dirname(assetsRoot);
      host.editorGenDir = path.join(projectRoot, "Temp", "UGCLanguage", "editorGen");
      host.corePath = null;
      for (const candidate of [
        path.join(projectRoot, "Temp", "UGCLanguage", "fcconfig.json"),
        path.join(projectRoot, "fcconfig.json"),
      ]) {
        try {
          const cfg = JSON.parse(fs.readFileSync(candidate, "utf8").replace(/^\uFEFF/, ""));
          if (typeof cfg.CorePath === "string" && cfg.CorePath) {
            host.corePath = cfg.CorePath;
            break;
          }
        } catch {
          // fall through
        }
      }
    }
  };

  /** Index one file from editor content, or from disk when content is null. */
  const ensureEntry = (filePath, content = null) => {
    if (!filePath) return null;
    retargetHost(filePath);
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

  const indexWorkspace = async (startPath, cancellationChecker = null) => {
    if (!startPath) return false;
    const files = workspaceFiles(startPath);
    for (let i = 0; i < files.length; i += 1) {
      if (cancellationChecker?.()) return false;
      indexOneFile(files[i]);
      if (i % 15 === 0) {
        await new Promise((resolvePromise) => setImmediate(resolvePromise));
      }
    }
    return true;
  };

  const indexWorkspaceSync = (startPath, cancellationChecker = null) => {
    if (!startPath) return false;
    const files = workspaceFiles(startPath);
    for (const file of files) {
      if (cancellationChecker?.()) return false;
      indexOneFile(file);
    }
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

    searchWorkspaceSymbols(startPath, query, maxResults = 50, cancellationChecker = null) {
      const completed = indexWorkspaceSync(startPath, cancellationChecker);
      if (!completed) return [];
      const signal = cancellationChecker
        ? { get aborted() { return cancellationChecker(); } }
        : undefined;
      return searchWorkspaceSymbols(index, query, { maxResults, signal });
    },

    async warmupWorkspaceIndex(startPath, cancellationChecker = null) {
      await indexWorkspace(startPath, cancellationChecker);
    },

    updateFileIndex(filePath, content) {
      if (filePath && typeof content === "string") index.setFile(filePath, content);
    },

    removeFileFromIndex(filePath) {
      index.removeFile(filePath);
    },

    clearIndexCache() {
      index.clear();
    },
  };
}
