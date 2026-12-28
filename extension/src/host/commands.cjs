"use strict";

const { extname } = require("node:path");
const { PREVIEW_SCHEME, isFcDocument } = require("./shared.cjs");
const { minimalEdit, editorEdits, rangeEdits } = require("./edits.cjs");

/**
 * User-facing commands (format document/selection, organize imports,
 * preview diff, explain config) plus the prepare* helpers the formatting
 * providers share. All formatting goes through the one core object; the
 * host only translates between VSCode documents/edits and core DTOs.
 */
function createCommands({ vscode, core, configResolver, diagnostics, log = null }) {
  const virtualDocuments = new Map();
  let virtualSerial = 0;

  function virtualDocument(content, extension) {
    virtualSerial += 1;
    const uri = vscode.Uri.from({
      scheme: PREVIEW_SCHEME,
      path: "/result-" + virtualSerial + "." + extension,
    });
    virtualDocuments.set(uri.toString(), content);
    return uri;
  }

  function virtualContent(uri) {
    return virtualDocuments.get(uri.toString()) ?? "";
  }

  function forgetVirtual(uri) {
    virtualDocuments.delete(uri.toString());
  }

  function disposeVirtuals() {
    virtualDocuments.clear();
  }

  function activeDocument() {
    const document = vscode.window.activeTextEditor?.document;

    if (!isFcDocument(document)) {
      void vscode.window.showInformationMessage("Open a .fcg or .fcc file first.");
      return null;
    }

    return document;
  }

  function withActiveEol(config, document) {
    const activeEol = document.eol === (vscode.EndOfLine?.CRLF ?? 2) ? "crlf" : "lf";
    return config.endOfLine === "preserve"
      ? { ...config, endOfLine: activeEol }
      : config;
  }

  function prepareFormat(document, allowEolChange = false, formattingOptions = null) {
    if (!isFcDocument(document)) {
      return { edits: [], error: null };
    }

    try {
      const config = configResolver.getResolvedConfig(document.uri.fsPath, document, formattingOptions);
      const effectiveConfig = withActiveEol(config, document);

      const result = core.formatConfiguredSource(document.getText(), document.uri.fsPath, {
        resolvedConfig: effectiveConfig,
      });

      if (result.ignored) {
        diagnostics.clear(document);
        return { edits: [], error: null };
      }

      if (result.output === null) {
        diagnostics.publish(document, result.diagnostics);
        return { edits: [], error: result.diagnostics[0]?.message ?? "Unable to format FC source" };
      }

      const prepared = editorEdits(document, result.output, vscode, { allowEolChange });

      if (prepared.error) {
        diagnostics.publish(document, [{ code: "editor-eol", message: prepared.error, start: 0 }]);
        return prepared;
      }

      diagnostics.clear(document);
      return prepared;
    } catch (error) {
      const message = String(error.message ?? error);
      log?.(`format failed for ${document.uri.fsPath}: ${message}`);
      diagnostics.publish(document, [{ code: "config-error", message, start: 0 }]);
      return { edits: [], error: message };
    }
  }

  function prepareRangeFormat(document, range, formattingOptions = null) {
    if (!isFcDocument(document)) {
      return { edits: [], error: null };
    }

    try {
      const config = configResolver.getResolvedConfig(document.uri.fsPath, document, formattingOptions);
      const effectiveConfig = withActiveEol(config, document);

      const result = core.formatConfiguredSource(document.getText(), document.uri.fsPath, {
        resolvedConfig: effectiveConfig,
      });

      if (result.ignored) {
        diagnostics.clear(document);
        return { edits: [], error: null };
      }

      if (result.output === null) {
        diagnostics.publish(document, result.diagnostics);
        return { edits: [], error: result.diagnostics[0]?.message ?? "Unable to format FC source" };
      }

      const edits = rangeEdits(document, result.output, range, vscode, core);
      diagnostics.clear(document);
      return { edits, error: null };
    } catch (error) {
      const message = String(error.message ?? error);
      log?.(`range format failed for ${document.uri.fsPath}: ${message}`);
      diagnostics.publish(document, [{ code: "config-error", message, start: 0 }]);
      return { edits: [], error: message };
    }
  }

  function prepareOrganizeImports(document) {
    if (!isFcDocument(document)) {
      return { edits: [] };
    }

    const source = document.getText();
    const kind = extname(document.uri.fsPath).slice(1).toLowerCase();
    const parsed = core.parseSource(source, kind);

    if (!parsed?.tree || parsed.diagnostics?.length) {
      return { edits: [], error: "Cannot organize imports: document has syntax errors." };
    }

    const eol = document.eol === (vscode.EndOfLine?.CRLF ?? 2) ? "\r\n" : "\n";
    const organized = core.organizeImports ? core.organizeImports(source, parsed.tree, [], eol) : source;

    if (organized === source) {
      return { edits: [] };
    }

    const edits = minimalEdit(document, organized, vscode);
    return { edits };
  }

  async function preview() {
    const document = activeDocument();

    if (!document) {
      return;
    }

    try {
      const config = configResolver.getResolvedConfig(document.uri.fsPath, document);
      const result = core.formatConfiguredSource(document.getText(), document.uri.fsPath, {
        resolvedConfig: config,
      });

      if (result.ignored) {
        void vscode.window.showInformationMessage("FC Format: this file is ignored by project config.");
        return;
      }

      if (result.output === null) {
        diagnostics.publish(document, result.diagnostics);
        void vscode.window.showErrorMessage("FC Format: " +
          (result.diagnostics[0]?.message ?? "Cannot format file"));
        return;
      }

      const uri = virtualDocument(result.output, extname(document.uri.fsPath).slice(1).toLowerCase());
      await vscode.commands.executeCommand("vscode.diff", document.uri, uri,
        "FC Format Preview", { preview: true });
    } catch (error) {
      void vscode.window.showErrorMessage("FC Format: " + String(error.message ?? error));
    }
  }

  async function explainConfig() {
    const document = activeDocument();

    if (!document) {
      return;
    }

    try {
      const config = configResolver.getResolvedConfig(document.uri.fsPath, document);
      const uri = virtualDocument(JSON.stringify(config, null, 2) + "\n", "json");
      const explanation = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(explanation, { preview: true });
    } catch (error) {
      void vscode.window.showErrorMessage("FC Format: " + String(error.message ?? error));
    }
  }

  async function initConfig() {
    const document = activeDocument();
    if (!document) return;

    try {
      const fs = require("node:fs");
      const path = require("node:path");
      const root = vscode.workspace?.getWorkspaceFolder?.(document.uri)?.uri?.fsPath
        ?? path.dirname(document.uri.fsPath);
      const target = path.join(root, ".fcfmt.json");
      if (fs.existsSync(target)) {
        void vscode.window.showInformationMessage("FC Format: .fcfmt.json already exists at " + target);
        return;
      }
      const resolved = configResolver.getResolvedConfig(document.uri.fsPath, document);
      const payload = {
        $schema: "./node_modules/fc-format/schema.json",
        ...resolved.options,
      };
      fs.writeFileSync(target, JSON.stringify(payload, null, 2) + "\n", "utf8");
      const doc = await vscode.workspace.openTextDocument(target);
      await vscode.window.showTextDocument(doc, { preview: false });
      void vscode.window.showInformationMessage("FC Format: created " + target);
    } catch (error) {
      void vscode.window.showErrorMessage("FC Format: " + String(error.message ?? error));
    }
  }

  function editorFormattingOptions(editor) {
    return editor?.options ? {
      tabSize: typeof editor.options.tabSize === "number" ? editor.options.tabSize : 2,
      insertSpaces: typeof editor.options.insertSpaces === "boolean" ? editor.options.insertSpaces : true,
    } : null;
  }

  async function formatCommand() {
    const document = activeDocument();

    if (!document) {
      return;
    }

    const editor = vscode.window.activeTextEditor;
    const formattingOptions = editorFormattingOptions(editor);

    const prepared = prepareFormat(document, true, formattingOptions);

    if (prepared.error) {
      void vscode.window.showErrorMessage("FC Format: " + prepared.error);
      return;
    }

    const applied = await editor.edit((builder) => {
      if (prepared.targetEol) {
        builder.setEndOfLine(prepared.targetEol);
      }

      for (const edit of prepared.edits) {
        builder.replace(edit.range, edit.newText);
      }
    });

    if (!applied) {
      void vscode.window.showErrorMessage("FC Format: VS Code could not apply the formatting edit.");
    }
  }

  async function formatSelectionCommand() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isFcDocument(editor.document)) {
      void vscode.window.showInformationMessage("Open a .fcg or .fcc file with an active selection first.");
      return;
    }

    const document = editor.document;
    const selection = editor.selection;

    if (!selection || selection.isEmpty) {
      await formatCommand();
      return;
    }

    const formattingOptions = editorFormattingOptions(editor);

    const prepared = prepareRangeFormat(document, selection, formattingOptions);

    if (prepared.error) {
      void vscode.window.showErrorMessage("FC Format: " + prepared.error);
      return;
    }

    if (prepared.edits.length === 0) {
      return;
    }

    const applied = await editor.edit((builder) => {
      for (const edit of prepared.edits) {
        builder.replace(edit.range, edit.newText);
      }
    });

    if (!applied) {
      void vscode.window.showErrorMessage("FC Format: VS Code could not apply range formatting edits.");
    }
  }

  async function organizeImportsCommand() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isFcDocument(editor.document)) {
      void vscode.window.showInformationMessage("Open a .fcg or .fcc file first.");
      return;
    }

    const prepared = prepareOrganizeImports(editor.document);
    if (prepared.error) {
      void vscode.window.showErrorMessage("FC Format: " + prepared.error);
      return;
    }

    if (prepared.edits.length === 0) {
      return;
    }

    await editor.edit((builder) => {
      for (const edit of prepared.edits) {
        builder.replace(edit.range, edit.newText);
      }
    });
  }

  async function fixAllSafeCommand() {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isFcDocument(editor.document)) {
      void vscode.window.showInformationMessage("Open a .fcg or .fcc file first.");
      return;
    }
    const document = editor.document;
    try {
      const lintResult = core.lintSource(document.getText(), {}, document.uri.fsPath);
      const diagnostics = lintResult?.lintResult?.diagnostics ?? lintResult?.diagnostics ?? [];
      const fixes = (diagnostics ?? [])
        .map((d) => d?.fix)
        .filter((f) => f && f.applicability === "safe" && typeof f.start === "number" && typeof f.end === "number")
        .sort((a, b) => (b.start - a.start) || (b.end - a.end));
      let lastStart = Number.POSITIVE_INFINITY;
      const applicable = [];
      for (const fix of fixes) {
        if (fix.end > lastStart) continue;
        applicable.push(fix);
        lastStart = fix.start;
      }
      if (applicable.length === 0) {
        void vscode.window.showInformationMessage("FC Format: no safe lint fixes available.");
        return;
      }
      const applied = await editor.edit((builder) => {
        for (const fix of applicable) {
          const start = document.positionAt(Math.max(0, Math.min(fix.start, document.getText().length)));
          const end = document.positionAt(Math.max(0, Math.min(fix.end, document.getText().length)));
          builder.replace(new vscode.Range(start, end), fix.text ?? "");
        }
      });
      if (!applied) {
        void vscode.window.showErrorMessage("FC Format: could not apply lint fixes.");
      }
    } catch (error) {
      void vscode.window.showErrorMessage("FC Format: " + String(error?.message ?? error));
    }
  }

  return {
    preview,
    explainConfig,
    initConfig,
    formatDocument: formatCommand,
    formatSelection: formatSelectionCommand,
    organizeImports: organizeImportsCommand,
    fixAllSafe: fixAllSafeCommand,
    prepareFormat,
    prepareRangeFormat,
    prepareOrganizeImports,
    virtualContent,
    forgetVirtual,
    disposeVirtuals,
  };
}

module.exports = { createCommands };
