"use strict";

const { isFcDocument, toVsCodeSymbol } = require("./shared.cjs");

const SELECTOR = [
  { scheme: "file", language: "ffugclanguage" },
  { scheme: "file", pattern: "**/*.fcg" },
  { scheme: "file", pattern: "**/*.fcc" },
];

/**
 * Language providers: formatting (document + range), organize-imports
 * code action, document symbols, completion, document links, folding
 * ranges and workspace symbols (Ctrl+T). Definition/signature help are
 * deliberately not registered: same-file locals belong to the official
 * LSP (see docs/history/v2/V2_ROADMAP.md, Phase 3 boundary). Workspace-symbol
 * cancellation bridges the VSCode token into an AbortController signal
 * the core query layer consumes directly.
 */
function registerProviders({ vscode, core, commands }) {
  const disposables = [];

  disposables.push(
    vscode.languages.registerDocumentFormattingEditProvider(SELECTOR, {
      provideDocumentFormattingEdits(document, options) {
        const prepared = commands.prepareFormat(document, true, options);

        if (prepared.error) {
          return [];
        }

        const edits = [...prepared.edits];

        if (prepared.targetEol && vscode.TextEdit?.setEndOfLine) {
          edits.push(vscode.TextEdit.setEndOfLine(prepared.targetEol));
        }

        return edits;
      },
    }),
    vscode.languages.registerDocumentRangeFormattingEditProvider(SELECTOR, {
      provideDocumentRangeFormattingEdits(document, range, options) {
        return commands.prepareRangeFormat(document, range, options).edits;
      },
    }),
    vscode.languages.registerCodeActionsProvider(SELECTOR, {
      provideCodeActions(document, _range, codeActionContext) {
        const requested = codeActionContext?.only;
        const wantsOrganize = !requested ||
          (requested.contains && requested.contains(vscode.CodeActionKind.SourceOrganizeImports));
        const wantsQuickFix = !requested ||
          (requested.contains && requested.contains(vscode.CodeActionKind.QuickFix));
        const wantsFixAll = !requested ||
          (requested.contains && requested.contains(vscode.CodeActionKind.SourceFixAll));

        const actions = [];

        if (wantsOrganize) {
          const prepared = commands.prepareOrganizeImports(document);
          if (prepared.edits.length > 0) {
            const action = new vscode.CodeAction("Organize FC Imports", vscode.CodeActionKind.SourceOrganizeImports);
            action.edit = new vscode.WorkspaceEdit();
            for (const edit of prepared.edits) {
              action.edit.replace(document.uri, edit.range, edit.newText);
            }
            actions.push(action);
          }
        }

        const safeFixDiagnostics = [];
        if (wantsQuickFix || wantsFixAll) {
          for (const diagnostic of codeActionContext?.diagnostics ?? []) {
            const fix = diagnostic?.fcFix;
            if (!fix || fix.applicability !== "safe") continue;
            if (typeof fix.start !== "number" || typeof fix.end !== "number") continue;
            safeFixDiagnostics.push(diagnostic);
            if (wantsQuickFix) {
              const title = fix.title || "Apply FC lint fix";
              const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
              action.edit = new vscode.WorkspaceEdit();
              const start = document.positionAt(Math.max(0, Math.min(fix.start, document.getText().length)));
              const end = document.positionAt(Math.max(0, Math.min(fix.end, document.getText().length)));
              action.edit.replace(document.uri, new vscode.Range(start, end), fix.text ?? "");
              action.diagnostics = [diagnostic];
              action.isPreferred = true;
              actions.push(action);
            }
          }
        }

        if (wantsFixAll && safeFixDiagnostics.length > 0) {
          // Apply non-overlapping fixes in reverse offset order.
          const fixes = safeFixDiagnostics
            .map((d) => ({ d, fix: d.fcFix }))
            .sort((a, b) => (b.fix.start - a.fix.start) || (b.fix.end - a.fix.end));
          const action = new vscode.CodeAction("Fix all safe FC lint issues", vscode.CodeActionKind.SourceFixAll);
          action.edit = new vscode.WorkspaceEdit();
          let lastStart = Number.POSITIVE_INFINITY;
          const picked = [];
          for (const item of fixes) {
            const { fix } = item;
            if (fix.end > lastStart) continue;
            const start = document.positionAt(Math.max(0, Math.min(fix.start, document.getText().length)));
            const end = document.positionAt(Math.max(0, Math.min(fix.end, document.getText().length)));
            action.edit.replace(document.uri, new vscode.Range(start, end), fix.text ?? "");
            picked.push(item.d);
            lastStart = fix.start;
          }
          action.diagnostics = picked;
          if (picked.length > 0) actions.push(action);
        }

        return actions;
      },
    }, {
      providedCodeActionKinds: [vscode.CodeActionKind.SourceOrganizeImports, vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.SourceFixAll],
    }),
    vscode.languages.registerDocumentSymbolProvider(SELECTOR, {
      provideDocumentSymbols(document) {
        if (!isFcDocument(document) || !core?.getFileIndex) return [];
        const index = core.getFileIndex(document.uri.fsPath, document.getText());
        if (!index || !index.symbols) return [];
        return index.symbols.map((sym) => toVsCodeSymbol(sym, vscode));
      },
    }),
    vscode.languages.registerCompletionItemProvider(SELECTOR, {
      provideCompletionItems(document, position) {
        if (!isFcDocument(document)) return [];

        const lineText = document.lineAt(position).text;
        const linePrefix = lineText.slice(0, position.character);

        // Pattern 1: Dot-access: <Target>.<Prefix> (e.g. "GridMath.Get" or "GridMath.")
        const dotMatch = linePrefix.match(/([A-Za-z0-9_]+)\.([A-Za-z0-9_]*)$/);
        let items = [];

        if (dotMatch && core?.getMemberCompletions) {
          const target = dotMatch[1];
          const prefix = dotMatch[2] ?? "";
          items = core.getMemberCompletions(document.uri.fsPath, document.getText(), target, prefix);
        } else if (core?.getLocalCompletions) {
          // Pattern 2: Identifier word mid-way: e.g. "FooB" or "Get"
          const wordMatch = linePrefix.match(/([A-Za-z0-9_]+)$/);
          if (wordMatch) {
            const prefix = wordMatch[1];
            items = core.getLocalCompletions(document.uri.fsPath, document.getText(), prefix);
          }
        }

        if (!items || items.length === 0) {
          return [];
        }

        const kindMap = {
          Function: vscode.CompletionItemKind?.Method ?? 1,
          EventListener: vscode.CompletionItemKind?.Event ?? 24,
          Property: vscode.CompletionItemKind?.Field ?? 4,
          Enum: vscode.CompletionItemKind?.Enum ?? 12,
          EnumMember: vscode.CompletionItemKind?.EnumMember ?? 19,
          Tuple: vscode.CompletionItemKind?.Struct ?? 21,
          Component: vscode.CompletionItemKind?.Interface ?? 7,
          Define: vscode.CompletionItemKind?.Constant ?? 20,
          Alias: vscode.CompletionItemKind?.TypeParameter ?? 24,
          Import: vscode.CompletionItemKind?.Module ?? 8,
        };

        return items.map((desc, idx) => {
          const item = new vscode.CompletionItem(
            desc.label,
            kindMap[desc.kind] ?? (vscode.CompletionItemKind?.Variable ?? 5)
          );
          item.detail = desc.detail;
          if (desc.docComment && vscode.MarkdownString) {
            item.documentation = new vscode.MarkdownString(desc.docComment);
          }
          if (desc.insertSnippet && vscode.SnippetString) {
            item.insertText = new vscode.SnippetString(desc.insertSnippet);
          } else if (desc.insertSnippet) {
            item.insertText = desc.insertSnippet.replace(/\$\d+/g, "");
          }
          // Automatically trigger parameter hints when function completion is accepted
          if (desc.kind === "Function") {
            item.command = {
              command: "editor.action.triggerParameterHints",
              title: "Trigger Parameter Hints",
            };
          }
          // Prioritize above extension goc keywords with sortText
          item.sortText = "00_" + idx.toString().padStart(4, "0");
          return item;
        });
      },
    }, "."),
    vscode.languages.registerDocumentLinkProvider(SELECTOR, {
      provideDocumentLinks(document) {
        if (!isFcDocument(document) || !core?.getDocumentLinks) return [];
        const links = core.getDocumentLinks(document.uri.fsPath, document.getText());
        return links.map((l) => {
          const range = new vscode.Range(
            new vscode.Position(Math.max(0, (l.range?.line ?? 1) - 1), Math.max(0, (l.range?.column ?? 0) + 1)),
            new vscode.Position(Math.max(0, (l.range?.endLine ?? 1) - 1), Math.max(0, (l.range?.endColumn ?? 0) - 1))
          );
          const targetUri = vscode.Uri?.file ? vscode.Uri.file(l.targetFilePath) : { fsPath: l.targetFilePath };
          const docLink = new vscode.DocumentLink(range, targetUri);
          docLink.tooltip = "Follow link (Ctrl + Click)";
          return docLink;
        });
      },
    }),
    vscode.languages.registerFoldingRangeProvider(SELECTOR, {
      provideFoldingRanges(document) {
        if (!isFcDocument(document) || !core?.getFoldingRanges) return [];
        const ranges = core.getFoldingRanges(document.uri.fsPath, document.getText());
        return ranges.map((r) => {
          const kind = r.kind === "imports"
            ? (vscode.FoldingRangeKind?.Imports ?? 1)
            : r.kind === "comment"
            ? (vscode.FoldingRangeKind?.Comment ?? 2)
            : undefined;
          return new vscode.FoldingRange(r.startLine, r.endLine, kind);
        });
      },
    }),
    vscode.languages.registerWorkspaceSymbolProvider({
      provideWorkspaceSymbols(query, token) {
        if (!core?.searchWorkspaceSymbols || !query || query.trim().length === 0) return [];
        if (token?.isCancellationRequested) return [];

        const folders = vscode.workspace?.workspaceFolders ?? [];
        if (folders.length === 0) return [];

        // Bridge the VSCode cancellation token into a real AbortSignal
        // the core query layer consumes (indexing loop + ranking scan).
        const controller = new AbortController();
        const subscription = token?.onCancellationRequested?.(() => controller.abort());
        const cleanup = () => {
          try {
            subscription?.dispose?.();
          } catch {
            // token already gone; nothing to release
          }
        };

        try {
          const results = [];

          for (const folder of folders) {
            if (controller.signal.aborted) return [];
            const folderPath = folder?.uri?.fsPath ?? "";
            if (!folderPath) continue;
            const folderResults = core.searchWorkspaceSymbols(folderPath, query, 50, controller.signal);
            results.push(...folderResults);
            if (results.length >= 50) break;
          }

          const kindMap = {
            Graph: vscode.SymbolKind?.Class ?? 4,
            Function: vscode.SymbolKind?.Function ?? 11,
            EventListener: vscode.SymbolKind?.Event ?? 23,
            Property: vscode.SymbolKind?.Field ?? 7,
            Enum: vscode.SymbolKind?.Enum ?? 9,
            EnumMember: vscode.SymbolKind?.EnumMember ?? 21,
            Tuple: vscode.SymbolKind?.Struct ?? 22,
            Component: vscode.SymbolKind?.Interface ?? 10,
            Define: vscode.SymbolKind?.Constant ?? 13,
            Alias: vscode.SymbolKind?.TypeParameter ?? 25,
            Import: vscode.SymbolKind?.Module ?? 1,
          };

          return results.slice(0, 50).map((r) => {
            const range = new vscode.Range(
              new vscode.Position(Math.max(0, (r.range?.line ?? 1) - 1), Math.max(0, r.range?.column ?? 0)),
              new vscode.Position(Math.max(0, (r.range?.endLine ?? 1) - 1), Math.max(0, (r.range?.endColumn ?? 0) - 1))
            );
            const targetUri = vscode.Uri?.file ? vscode.Uri.file(r.filePath) : { fsPath: r.filePath };
            const location = new vscode.Location(targetUri, range);
            return new vscode.SymbolInformation(
              r.name,
              kindMap[r.kind] ?? (vscode.SymbolKind?.Variable ?? 12),
              r.containerName,
              location
            );
          });
        } finally {
          cleanup();
        }
      },
    }),
  );

  return disposables;
}

module.exports = { registerProviders, SELECTOR };
