"use strict";

/**
 * VSCode host entry point. Registration and DTO translation live in
 * `host/` modules (config bridge, diagnostics, commands, providers,
 * edits, shared); this file only composes them around one core object
 * and owns activation. Provider/command IDs and settings IDs are
 * external contracts and never change here.
 */

const { existsSync, readFileSync, statSync } = require("node:fs");
const { basename, join } = require("node:path");

const { createConfigResolver } = require("./host/config-bridge.cjs");
const { createDiagnostics } = require("./host/diagnostics.cjs");
const { createCommands } = require("./host/commands.cjs");
const { registerProviders } = require("./host/providers.cjs");
const { minimalEdit, editorEdits, rangeEdits } = require("./host/edits.cjs");
const { PREVIEW_SCHEME, isFcDocument } = require("./host/shared.cjs");

const DIAGNOSTIC_DELAY_MS = 200;

/** Register VS Code UI against the shared core. Exported for host-free tests. */
function createExtension(vscode, core, context, { diagnosticDelayMs = DIAGNOSTIC_DELAY_MS } = {}) {
  const outputChannel = vscode.window?.createOutputChannel?.("FC Format") ?? null;
  const log = (message) => {
    try {
      outputChannel?.appendLine(message);
    } catch {
      // Output channel unavailable (headless host): logging is best-effort.
    }
  };

  const statusBar = vscode.window?.createStatusBarItem?.() ?? null;
  if (statusBar) {
    statusBar.text = "$(symbol-method) FC Format";
    statusBar.tooltip = "FC Format: workspace index and lint status";
    statusBar.show?.();
    context.subscriptions.push(statusBar);
  }
  if (outputChannel) {
    context.subscriptions.push(outputChannel);
  }

  const configResolver = createConfigResolver(vscode, core);
  const diagnostics = createDiagnostics({
    vscode,
    core,
    configResolver,
    delayMs: diagnosticDelayMs,
    log,
  });
  context.subscriptions.push(diagnostics.collection);

  const commands = createCommands({ vscode, core, configResolver, diagnostics, log });
  context.subscriptions.push(...registerProviders({ vscode, core, commands }));

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, {
      provideTextDocumentContent(uri) {
        return commands.virtualContent(uri);
      },
    }),
    vscode.commands.registerCommand("fcfmt.preview", commands.preview),
    vscode.commands.registerCommand("fcfmt.explainConfig", commands.explainConfig),
    vscode.commands.registerCommand("fcfmt.formatDocument", commands.formatDocument),
    vscode.commands.registerCommand("fcfmt.formatSelection", commands.formatSelection),
    vscode.commands.registerCommand("fcfmt.organizeImports", commands.organizeImports),
    vscode.workspace.onDidOpenTextDocument((document) => diagnostics.schedule(document)),
    vscode.workspace.onDidChangeTextDocument((event) => diagnostics.schedule(event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diagnostics.cancel(document);

      if (document.uri.scheme === PREVIEW_SCHEME) {
        commands.forgetVirtual(document.uri);
      }
    }),
    { dispose() {
      diagnostics.dispose();
      commands.disposeVirtuals();
      for (const timer of sourceTimers.values()) {
        clearTimeout(timer);
      }
      sourceTimers.clear();
      configResolver.clear();
      try {
        core?.persistIndex?.();
      } catch {
        // Persisting on shutdown is best-effort.
      }
      core?.clearIndexCache?.();
    } },
  );

  // One watcher for config files (refresh diagnostics + resolved config)
  // and FC sources changed outside open editors (debounced reindex).
  const CONFIG_BASENAMES = new Set([".fcfmt.json", ".fcfmtignore", ".editorconfig"]);
  const sourceTimers = new Map();

  function scheduleSourceReindex(fsPath) {
    const earlier = sourceTimers.get(fsPath);
    if (earlier) clearTimeout(earlier);
    sourceTimers.set(fsPath, setTimeout(() => {
      sourceTimers.delete(fsPath);
      const open = (vscode.workspace.textDocuments ?? []).find((d) => d.uri?.fsPath === fsPath);
      if (open) {
        diagnostics.schedule(open);
        return;
      }
      try {
        core?.updateFileIndex?.(fsPath, readFileSync(fsPath, "utf8"));
      } catch {
        // File vanished between event and read; delete path handles removal.
      }
    }, 300));
  }

  function onWatchEvent(event) {
    const fsPath = event?.fsPath ?? "";
    if (!fsPath || CONFIG_BASENAMES.has(basename(fsPath))) {
      diagnostics.refreshOpenDocuments();
      return;
    }
    if (/\.(fcg|fcc)$/i.test(fsPath)) {
      scheduleSourceReindex(fsPath);
    }
  }

  function onWatchDelete(event) {
    const fsPath = event?.fsPath ?? "";
    if (!fsPath || CONFIG_BASENAMES.has(basename(fsPath))) {
      diagnostics.refreshOpenDocuments();
      return;
    }
    if (/\.(fcg|fcc)$/i.test(fsPath)) {
      const timer = sourceTimers.get(fsPath);
      if (timer) {
        clearTimeout(timer);
        sourceTimers.delete(fsPath);
      }
      core?.removeFileFromIndex?.(fsPath);
    }
  }

  const fileWatcher = vscode.workspace.createFileSystemWatcher(
    "**/{.fcfmt.json,.fcfmtignore,.editorconfig,*.fcg,*.fcc}");
  context.subscriptions.push(
    fileWatcher,
    fileWatcher.onDidChange(onWatchEvent),
    fileWatcher.onDidCreate(onWatchEvent),
    fileWatcher.onDidDelete(onWatchDelete),
  );

  if (vscode.workspace.onDidChangeConfiguration) {
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("fc-format")) {
          diagnostics.refreshOpenDocuments();
        }
      })
    );
  }

  function looksLikeFcWorkspace(folderPath) {
    try {
      if (existsSync(join(folderPath, "fcconfig.json")) || existsSync(join(folderPath, ".fcfmt.json"))) return true;
      if (statSync(join(folderPath, "Assets")).isDirectory()) return true;
    } catch {
      // not an FC workspace root
    }
    return false;
  }

  // Low-priority background warm-up of the symbol index (persisted
  // snapshot first, changed files rebuilt during the walk). Skip folders
  // that do not look like a Craftland/FC workspace to avoid needless work.
  if (core?.warmupWorkspaceIndex) {
    const folders = vscode.workspace?.workspaceFolders ?? [];
    for (const folder of folders) {
      const folderPath = folder?.uri?.fsPath;
      if (folderPath && looksLikeFcWorkspace(folderPath)) {
        setTimeout(() => {
          if (statusBar) {
            statusBar.text = "$(sync~spin) FC Format: indexing…";
          }
          Promise.resolve(core.warmupWorkspaceIndex(folderPath))
            .then(() => {
              if (statusBar) {
                statusBar.text = "$(check) FC Format: ready";
              }
              log(`workspace index ready: ${folderPath}`);
            })
            .catch((error) => {
              if (statusBar) {
                statusBar.text = "$(symbol-method) FC Format";
              }
              log(`workspace index failed for ${folderPath}: ${String(error?.message ?? error)}`);
            });
        }, 500);
      }
    }
  }

  // Incremental symbol index updates on file save and file lifecycle
  if (vscode.workspace?.onDidSaveTextDocument) {
    context.subscriptions.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (isFcDocument(doc) && core?.updateFileIndex) {
          core.updateFileIndex(doc.uri.fsPath, doc.getText());
        }
      })
    );
  }

  if (vscode.workspace?.onDidDeleteFiles) {
    context.subscriptions.push(
      vscode.workspace.onDidDeleteFiles((event) => {
        if (core?.removeFileFromIndex) {
          for (const file of event.files ?? []) {
            core.removeFileFromIndex(file.fsPath);
          }
        }
      })
    );
  }

  for (const document of vscode.workspace.textDocuments) {
    diagnostics.schedule(document);
  }

  return {
    refreshDiagnostics: diagnostics.refresh,
    clearConfigCache: configResolver.clear,
    getResolvedConfig: configResolver.getResolvedConfig,
    diagnostics,
    commands,
    configResolver,
  };
}

async function activate(context) {
  const vscode = require("vscode");
  const adapter = await import("./core/service/extension-core.mjs");

  const persistDir = context?.storageUri?.fsPath ?? context?.storagePath ?? null;
  const core = adapter.createExtensionCore(
    persistDir ? { persistPath: join(persistDir, "workspace-index.json") } : {},
  );

  createExtension(vscode, core, context);
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  createExtension,
  minimalEdit,
  editorEdits,
  rangeEdits,
  isFcDocument,
};
