/**
 * @fileoverview Minimal stdio JSON-RPC/LSP server for FC (0 runtime deps).
 *
 * Pha A: formatting, range formatting, diagnostics, code actions.
 * Optional symbol features are capability-gated (off by default for conflict-prone ones).
 */

import { pathToFileURL, fileURLToPath } from "node:url";
import { extname } from "node:path";

import { createExtensionCore } from "./extension-core.mjs";
import { applySafeLintFixes } from "../lint/engine.mjs";
import { computeRangeEdits } from "../format/format.mjs";

const DEFAULT_CAPABILITIES = Object.freeze({
  formatting: true,
  rangeFormatting: true,
  diagnostics: true,
  codeAction: true,
  documentSymbol: true,
  foldingRange: true,
  documentLink: true,
  workspaceSymbol: true,
  completion: false,
  definition: false,
  hover: false,
  signatureHelp: false,
  references: false,
  rename: false,
});

export function resolveCapabilities(caps = {}) {
  return { ...DEFAULT_CAPABILITIES, ...(caps && typeof caps === "object" ? caps : {}) };
}

function asFilePath(uriOrPath) {
  if (!uriOrPath) return "";
  if (uriOrPath.startsWith("file://")) {
    try { return fileURLToPath(uriOrPath); } catch { return uriOrPath; }
  }
  return uriOrPath;
}

function positionToOffset(text, position) {
  const line = Math.max(0, position?.line ?? 0);
  const character = Math.max(0, position?.character ?? 0);
  let i = 0;
  let currentLine = 0;
  while (i < text.length && currentLine < line) {
    const ch = text[i];
    if (ch === "\n") { i += 1; currentLine += 1; continue; }
    if (ch === "\r") { i += 1; if (text[i] === "\n") i += 1; currentLine += 1; continue; }
    i += 1;
  }
  let col = 0;
  while (i < text.length && col < character) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") break;
    const code = text.codePointAt(i);
    const size = code > 0xffff ? 2 : 1;
    col += size;
    i += code > 0xffff ? 2 : 1;
  }
  return i;
}

function offsetToPosition(text, offset) {
  const clamped = Math.max(0, Math.min(offset ?? 0, text.length));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i += 1) {
    const ch = text[i];
    if (ch === "\n") { line += 1; lineStart = i + 1; }
    else if (ch === "\r") { if (text[i + 1] === "\n" && i + 1 < clamped) i += 1; line += 1; lineStart = i + 1; }
  }
  let character = 0;
  for (let i = lineStart; i < clamped; ) {
    const code = text.codePointAt(i);
    const size = code > 0xffff ? 2 : 1;
    character += size;
    i += code > 0xffff ? 2 : 1;
  }
  return { line, character };
}

function rangeFromOffsets(text, start, end) {
  return { start: offsetToPosition(text, start), end: offsetToPosition(text, end) };
}

function toLspDiagnostics(text, issues) {
  return (issues ?? []).map((issue) => {
    const start = Math.max(0, Math.min(issue.start ?? 0, text.length));
    const end = Math.max(start, Math.min(issue.end ?? start + 1, text.length));
    return {
      range: rangeFromOffsets(text, start, end),
      severity: issue.severity === "error" ? 1 : issue.severity === "information" ? 3 : 2,
      code: issue.code ?? issue.ruleId,
      source: issue.source === "parse" || !issue.ruleId ? "fc-format" : "fc-lint",
      message: issue.message ?? String(issue),
      data: issue.fix ? { fix: issue.fix, ruleId: issue.ruleId } : (issue.ruleId ? { ruleId: issue.ruleId } : undefined),
    };
  });
}

function computeMinimalTextEdits(oldText, newText) {
  if (oldText === newText) return [];
  let start = 0;
  while (start < oldText.length && start < newText.length && oldText[start] === newText[start]) start += 1;
  let oldEnd = oldText.length;
  let newEnd = newText.length;
  while (oldEnd > start && newEnd > start && oldText[oldEnd - 1] === newText[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
  return [{ range: rangeFromOffsets(oldText, start, oldEnd), newText: newText.slice(start, newEnd) }];
}

function kindForPath(filePath) {
  return extname(filePath).toLowerCase() === ".fcc" ? "fcc" : "fcg";
}

function lineTextAt(text, line) {
  const start = positionToOffset(text, { line, character: 0 });
  let end = start;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
  return { text: text.slice(start, end), start, end };
}

function symbolKind(nameKind) {
  const map = {
    Function: 12, EventListener: 24, Property: 7, Enum: 10, EnumMember: 22,
    Tuple: 23, Component: 11, Define: 14, Alias: 26, Import: 9, Graph: 5, Module: 2,
  };
  return map[nameKind] ?? 13;
}

function completionItemKind(nameKind) {
  const map = {
    Function: 3, EventListener: 23, Property: 5, Enum: 13, EnumMember: 20,
    Tuple: 22, Component: 8, Define: 21, Alias: 25, Import: 9, Graph: 7,
  };
  return map[nameKind] ?? 6;
}

function lspRangeFromCore(range, text) {
  if (!range) return rangeFromOffsets(text, 0, 0);
  const line = Math.max(0, (range.line ?? 1) - 1);
  const column = Math.max(0, range.column ?? 0);
  const endLine = Math.max(0, (range.endLine ?? range.line ?? 1) - 1);
  const endColumn = Math.max(0, range.endColumn ?? (column + 1));
  return { start: { line, character: column }, end: { line: endLine, character: endColumn } };
}

function escapeRegExp(s) {
  return String(s).replace(/[^A-Za-z0-9_]/g, (ch) => "\\" + ch);
}

function findMemberReferencesInText(text, alias, member) {
  const re = new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(alias)}\.${escapeRegExp(member)}(?=[^A-Za-z0-9_]|$)`, "gm");
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    const prefixLen = m[1] ? m[1].length : 0;
    const start = m.index + prefixLen + alias.length + 1;
    out.push({ start, end: start + member.length });
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return out;
}

export class FcLspServer {
  constructor({ core = createExtensionCore(), capabilities = {} } = {}) {
    this.core = core;
    this.capabilities = resolveCapabilities(capabilities);
    this.documents = new Map();
    this.shutdownRequested = false;
  }

  getText(uri) {
    return this.documents.get(uri)?.text ?? null;
  }

  _setText(uri, text, version) {
    this.documents.set(uri, { text, version });
  }

  _lint(uri) {
    if (!this.capabilities.diagnostics) return [];
    const doc = this.documents.get(uri);
    if (!doc) return [];
    const filePath = asFilePath(uri);
    const kind = kindForPath(filePath);
    const parseResult = this.core.parseSource(doc.text, kind);
    const issues = [...(parseResult?.diagnostics ?? [])];
    const lint = this.core.lintDocument
      ? this.core.lintDocument(parseResult, doc.text, {}, filePath)
      : this.core.lintSource?.(doc.text, {}, filePath);
    if (lint?.diagnostics) issues.push(...lint.diagnostics);
    return toLspDiagnostics(doc.text, issues);
  }

  _publishDiagnostics(uri) {
    return { jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: this._lint(uri) } };
  }

  async handleMessage(message) {
    if (!message || typeof message !== "object") return null;
    const { id, method, params } = message;

    if (method === "initialize") {
      const rootUri = params?.rootUri ?? null;
      const rootPath = params?.rootPath ?? (rootUri ? asFilePath(rootUri) : null);
      if (rootPath) { try { void this.core.warmupWorkspaceIndex?.(rootPath); } catch {} }
      const caps = this.capabilities;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          capabilities: {
            positionEncoding: "utf-16",
            textDocumentSync: 1,
            documentFormattingProvider: !!caps.formatting,
            documentRangeFormattingProvider: !!caps.rangeFormatting,
            codeActionProvider: caps.codeAction ? { codeActionKinds: ["quickfix", "source.organizeImports", "source.fixAll"] } : false,
            documentSymbolProvider: !!caps.documentSymbol,
            foldingRangeProvider: !!caps.foldingRange,
            documentLinkProvider: caps.documentLink ? {} : false,
            workspaceSymbolProvider: !!caps.workspaceSymbol,
            definitionProvider: !!caps.definition,
            hoverProvider: !!caps.hover,
            completionProvider: caps.completion ? { triggerCharacters: ["."] } : undefined,
            signatureHelpProvider: caps.signatureHelp ? { triggerCharacters: ["(", ","] } : undefined,
            referencesProvider: !!caps.references,
            renameProvider: !!caps.rename ? { prepareProvider: false } : false,
          },
          serverInfo: { name: "fc-lsp", version: "0.1.0" },
        },
      };
    }

    if (method === "initialized") return null;
    if (method === "shutdown") { this.shutdownRequested = true; return { jsonrpc: "2.0", id, result: null }; }
    if (method === "exit") return { __exit: this.shutdownRequested ? 0 : 1 };

    if (method === "textDocument/didOpen") {
      const td = params?.textDocument;
      if (td?.uri) { this._setText(td.uri, td.text ?? "", td.version ?? 0); return this._publishDiagnostics(td.uri); }
      return null;
    }
    if (method === "textDocument/didChange") {
      const td = params?.textDocument;
      const changes = params?.contentChanges ?? [];
      if (td?.uri && changes.length > 0) {
        const last = changes[changes.length - 1];
        this._setText(td.uri, last.text ?? this.getText(td.uri) ?? "", td.version ?? 0);
        return this._publishDiagnostics(td.uri);
      }
      return null;
    }
    if (method === "textDocument/didSave") {
      const uri = params?.textDocument?.uri;
      if (uri && this.documents.has(uri)) return this._publishDiagnostics(uri);
      return null;
    }
    if (method === "textDocument/didClose") {
      const uri = params?.textDocument?.uri;
      if (uri) {
        this.documents.delete(uri);
        return { jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } };
      }
      return null;
    }

    if (method === "textDocument/formatting") {
      if (!this.capabilities.formatting) return { jsonrpc: "2.0", id, result: [] };
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const res = this.core.formatConfiguredSource(text, asFilePath(uri), { options: {} });
      if (res?.ignored || res?.output == null) return { jsonrpc: "2.0", id, result: [] };
      return { jsonrpc: "2.0", id, result: computeMinimalTextEdits(text, res.output) };
    }

    if (method === "textDocument/rangeFormatting") {
      if (!this.capabilities.rangeFormatting) return { jsonrpc: "2.0", id, result: [] };
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const filePath = asFilePath(uri);
      const range = params?.range;
      if (!range) {
        const res = this.core.formatConfiguredSource(text, filePath, { options: {} });
        if (res?.ignored || res?.output == null) return { jsonrpc: "2.0", id, result: [] };
        return { jsonrpc: "2.0", id, result: computeMinimalTextEdits(text, res.output) };
      }
      const start = positionToOffset(text, range.start);
      const end = positionToOffset(text, range.end);
      const { edits, diagnostics } = computeRangeEdits(text, kindForPath(filePath), { start, end }, {});
      if (diagnostics?.length) return { jsonrpc: "2.0", id, result: [] };
      return {
        jsonrpc: "2.0",
        id,
        result: (edits ?? []).map((edit) => ({
          range: rangeFromOffsets(text, edit.start, edit.end),
          newText: edit.newText,
        })),
      };
    }

    if (method === "textDocument/codeAction") {
      if (!this.capabilities.codeAction) return { jsonrpc: "2.0", id, result: [] };
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const filePath = asFilePath(uri);
      const actions = [];
      const only = params?.context?.only;
      const wants = (kind) => !only || only.some((k) => kind.startsWith(k) || k.startsWith(kind));

      if (wants("source.organizeImports")) {
        const parsed = this.core.parseSource(text, kindForPath(filePath));
        if (parsed?.tree && !(parsed.diagnostics?.length)) {
          const organized = this.core.organizeImports(text, parsed.tree, [], "\n");
          if (organized !== text) {
            actions.push({ title: "Organize FC Imports", kind: "source.organizeImports", edit: { changes: { [uri]: computeMinimalTextEdits(text, organized) } } });
          }
        }
      }

      if (wants("quickfix") || wants("source.fixAll")) {
        const lint = this.core.lintSource(text, {}, filePath);
        const diagnostics = lint?.lintResult?.diagnostics ?? lint?.diagnostics ?? [];
        const safe = diagnostics.filter((d) => d?.fix?.applicability === "safe");
        for (const d of safe) {
          if (!wants("quickfix")) break;
          actions.push({
            title: d.fix.title || "Apply FC lint fix",
            kind: "quickfix",
            diagnostics: toLspDiagnostics(text, [d]),
            edit: { changes: { [uri]: [{ range: rangeFromOffsets(text, d.fix.start, d.fix.end), newText: d.fix.text ?? "" }] } },
          });
        }
        if (wants("source.fixAll") && safe.length > 0) {
          const fixed = applySafeLintFixes(text, safe);
          if (fixed.applied > 0 && fixed.output !== text) {
            actions.push({ title: "Fix all safe FC lint issues", kind: "source.fixAll", edit: { changes: { [uri]: computeMinimalTextEdits(text, fixed.output) } } });
          }
        }
      }
      return { jsonrpc: "2.0", id, result: actions };
    }

    if (method === "textDocument/documentSymbol" && this.capabilities.documentSymbol) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const index = this.core.getFileIndex(asFilePath(uri), text);
      const symbols = (index?.symbols ?? []).map((sym) => ({
        name: sym.name,
        kind: 1,
        range: rangeFromOffsets(text, sym.start ?? 0, sym.end ?? sym.start ?? 0),
        selectionRange: rangeFromOffsets(text, sym.start ?? 0, sym.nameEnd ?? sym.end ?? sym.start ?? 0),
      }));
      return { jsonrpc: "2.0", id, result: symbols };
    }

    if (method === "textDocument/foldingRange" && this.capabilities.foldingRange) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const ranges = this.core.getFoldingRanges(asFilePath(uri), text) ?? [];
      return { jsonrpc: "2.0", id, result: ranges.map((r) => ({ startLine: r.startLine, endLine: r.endLine, kind: r.kind === "imports" ? "imports" : r.kind === "comment" ? "comment" : "region" })) };
    }

    if (method === "textDocument/documentLink" && this.capabilities.documentLink) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const links = this.core.getDocumentLinks(asFilePath(uri), text) ?? [];
      return { jsonrpc: "2.0", id, result: links.map((l) => ({
        range: {
          start: { line: Math.max(0, (l.range?.line ?? 1) - 1), character: Math.max(0, (l.range?.column ?? 0) + 1) },
          end: { line: Math.max(0, (l.range?.endLine ?? 1) - 1), character: Math.max(0, (l.range?.endColumn ?? 0) - 1) },
        },
        target: pathToFileURL(l.targetFilePath).toString(),
      })) };
    }

    if (method === "textDocument/definition" && this.capabilities.definition) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: null };
      const pos = params?.position ?? { line: 0, character: 0 };
      const line = lineTextAt(text, pos.line);
      const def = this.core.findDefinition(asFilePath(uri), text, line.text, pos.character);
      if (!def) return { jsonrpc: "2.0", id, result: null };
      const defPath = def.filePath || asFilePath(uri);
      let defText = defPath === asFilePath(uri) ? text : null;
      if (defText == null) {
        try { defText = (await import("node:fs")).readFileSync(defPath, "utf8"); } catch { defText = ""; }
      }
      return {
        jsonrpc: "2.0", id,
        result: { uri: pathToFileURL(defPath).toString(), range: lspRangeFromCore(def.range, defText) },
      };
    }

    if (method === "textDocument/hover" && this.capabilities.hover) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: null };
      const pos = params?.position ?? { line: 0, character: 0 };
      const line = lineTextAt(text, pos.line);
      const def = this.core.findDefinition(asFilePath(uri), text, line.text, pos.character);
      if (!def) return { jsonrpc: "2.0", id, result: null };
      const parts = [];
      const name = def.name || def.symbol?.name;
      const detail = def.detail || def.symbol?.detail || def.signature;
      if (name) parts.push(`**${name}**`);
      if (detail) parts.push("`" + String(detail) + "`");
      if (def.filePath) parts.push(String(def.filePath));
      if (parts.length === 0) return { jsonrpc: "2.0", id, result: null };
      return { jsonrpc: "2.0", id, result: { contents: { kind: "markdown", value: parts.join("\n\n") } } };
    }

    if (method === "textDocument/completion" && this.capabilities.completion) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: [] };
      const pos = params?.position ?? { line: 0, character: 0 };
      const line = lineTextAt(text, pos.line);
      const prefix = line.text.slice(0, pos.character);
      let items = [];
      const dotMatch = prefix.match(/([A-Za-z0-9_]+)\.([A-Za-z0-9_]*)$/);
      if (dotMatch) {
        items = this.core.getMemberCompletions(asFilePath(uri), text, dotMatch[1], dotMatch[2] ?? "") ?? [];
      } else {
        const word = prefix.match(/([A-Za-z0-9_]+)$/);
        if (word) items = this.core.getLocalCompletions(asFilePath(uri), text, word[1]) ?? [];
      }
      return {
        jsonrpc: "2.0", id,
        result: items.map((item) => ({
          label: item.label,
          kind: completionItemKind(item.kind),
          detail: item.detail,
          documentation: item.docComment ? { kind: "markdown", value: item.docComment } : undefined,
          insertText: item.insertSnippet ? item.insertSnippet.replace(/\$\d+/g, "") : item.label,
        })),
      };
    }

    if (method === "textDocument/signatureHelp" && this.capabilities.signatureHelp) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: null };
      const pos = params?.position ?? { line: 0, character: 0 };
      const line = lineTextAt(text, pos.line);
      const help = this.core.getSignatureHelp(asFilePath(uri), text, line.text, pos.character);
      if (!help) return { jsonrpc: "2.0", id, result: null };
      const sig = help.signature ?? help;
      return {
        jsonrpc: "2.0", id,
        result: {
          signatures: [{ label: sig.label ?? String(sig), documentation: sig.documentation, parameters: (sig.parameters ?? []).map((p) => ({ label: p.label ?? p })) }],
          activeSignature: 0,
          activeParameter: help.activeParameter ?? 0,
        },
      };
    }

    if (method === "workspace/symbol" && this.capabilities.workspaceSymbol) {
      const query = params?.query ?? "";
      // search across known indexed roots; fall back to open documents
      const roots = new Set();
      for (const uri of this.documents.keys()) roots.add(asFilePath(uri));
      const out = [];
      for (const root of roots) {
        for (const r of this.core.searchWorkspaceSymbols(root, query, 50) ?? []) {
          out.push({
            name: r.name,
            kind: symbolKind(r.kind),
            location: { uri: pathToFileURL(r.filePath).toString(), range: lspRangeFromCore(r.range, "") },
            containerName: r.containerName,
          });
        }
        if (out.length >= 100) break;
      }
      return { jsonrpc: "2.0", id, result: out.slice(0, 100) };
    }

    if ((method === "textDocument/references" && this.capabilities.references) ||
        (method === "textDocument/rename" && this.capabilities.rename)) {
      const uri = params?.textDocument?.uri;
      const text = this.getText(uri);
      if (text == null) return { jsonrpc: "2.0", id, result: method === "textDocument/rename" ? null : [] };
      const pos = params?.position ?? { line: 0, character: 0 };
      const line = lineTextAt(text, pos.line);
      const prefix = line.text.slice(0, pos.character);
      const suffix = line.text.slice(pos.character);
      const left = (prefix.match(/([A-Za-z0-9_\.]+)$/) || ["",""])[1];
      const right = (suffix.match(/^([A-Za-z0-9_]+)/) || ["",""])[1];
      const expr = (left + right);
      // Conservative: only support cross-file member refs Alias.Member
      if (!expr.includes(".")) {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Fail-closed: only Alias.Member cross-file ${method} is supported` } };
      }
      const [alias, member] = expr.split(".");
      if (!alias || !member) {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Fail-closed: unresolved ${method} target` } };
      }
      const def = this.core.findDefinition(asFilePath(uri), text, line.text, pos.character);
      if (!def || !def.filePath) {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Fail-closed: unresolved ${method} target` } };
      }

      const locations = [];
      // include definition
      try {
        const defText = (await import("node:fs")).readFileSync(def.filePath, "utf8");
        locations.push({ uri: pathToFileURL(def.filePath).toString(), range: lspRangeFromCore(def.range, defText) });
      } catch {}

      // scan open/indexed candidate files for same alias.member text
      const candidateUris = [uri, ...this.documents.keys()];
      const candidates = [];
      for (const candUri of candidateUris) {
        const candPath = asFilePath(candUri);
        if (candidates.some((c) => c.path === candPath)) continue;
        let candText = this.getText(candUri);
        if (candText == null) { try { candText = (await import("node:fs")).readFileSync(candPath, "utf8"); } catch { candText = null; } }
        if (candText != null) candidates.push({ uri: candUri.startsWith("file://") ? candUri : pathToFileURL(candPath).toString(), path: candPath, text: candText });
      }
      // also scan workspace index known files? not exposed; keep to open docs + definition file
      if (!candidates.some((c) => c.path === def.filePath)) {
        try {
          const defText = (await import("node:fs")).readFileSync(def.filePath, "utf8");
          candidates.push({ uri: pathToFileURL(def.filePath).toString(), path: def.filePath, text: defText });
        } catch {}
      }

      const refs = [];
      for (const cand of candidates) {
        for (const hit of findMemberReferencesInText(cand.text, alias, member)) {
          refs.push({ uri: cand.uri, range: rangeFromOffsets(cand.text, hit.start, hit.end) });
        }
      }

      if (method === "textDocument/references") {
        // include definition only if not already present
        const all = [...refs];
        for (const loc of locations) {
          if (!all.some((r) => r.uri === loc.uri && r.range.start.line === loc.range.start.line && r.range.start.character === loc.range.start.character)) {
            all.unshift(loc);
          }
        }
        return { jsonrpc: "2.0", id, result: all };
      }

      // rename
      const newName = params?.newName;
      if (!newName || !/^[_A-Za-z][_A-Za-z0-9]*$/.test(newName)) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid rename identifier" } };
      }
      if (refs.length === 0) {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: "Fail-closed: no unambiguous references found for rename" } };
      }
      const changes = {};
      for (const ref of refs) {
        (changes[ref.uri] ??= []).push({ range: ref.range, newText: newName });
      }
      return { jsonrpc: "2.0", id, result: { changes } };
    }

    if (id !== undefined) return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    return null;
  }
}

export function createLspConnection(server, input = process.stdin, output = process.stdout) {
  let buffer = Buffer.alloc(0);
  let contentLength = null;

  function send(msg) {
    const json = JSON.stringify(msg);
    const header = `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n`;
    output.write(header);
    output.write(json);
  }

  async function processBuffer() {
    while (true) {
      if (contentLength == null) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const header = buffer.slice(0, headerEnd).toString("utf8");
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) { buffer = buffer.slice(headerEnd + 4); continue; }
        contentLength = Number(match[1]);
        buffer = buffer.slice(headerEnd + 4);
      }
      if (buffer.length < contentLength) return;
      const body = buffer.slice(0, contentLength).toString("utf8");
      buffer = buffer.slice(contentLength);
      contentLength = null;
      let msg;
      try { msg = JSON.parse(body); } catch { continue; }
      const response = await server.handleMessage(msg);
      if (response?.__exit !== undefined) {
        output.end?.();
        process.exit(response.__exit);
      }
      if (Array.isArray(response)) for (const item of response) send(item);
      else if (response) send(response);
    }
  }

  input.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    void processBuffer();
  });

  return { send };
}
