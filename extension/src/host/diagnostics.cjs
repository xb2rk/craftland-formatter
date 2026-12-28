"use strict";

const { extname } = require("node:path");
const { isFcDocument } = require("./shared.cjs");

/**
 * Diagnostic collection lifecycle: debounced refresh per document,
 * version-guarded scheduling (a timer captured for version N never
 * publishes over newer text - it reschedules instead), stale entries
 * cleared on close/ignore, and an optional log sink for the output
 * channel.
 */
function createDiagnostics({ vscode, core, configResolver, delayMs = 200, log = null, onPublish = null }) {
  const collection = vscode.languages.createDiagnosticCollection("fcfmt");
  const timers = new Map();

  function toDiagnostic(document, issue) {
    const length = document.getText().length;
    const start = Math.max(0, Math.min(issue.start ?? 0, length));
    const end = Math.max(start, Math.min(issue.end ?? start + 1, length));
    const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
    const severity = issue.severity === "warning" || issue.severity === "warn"
      ? (vscode.DiagnosticSeverity?.Warning ?? 1)
      : issue.severity === "information"
      ? (vscode.DiagnosticSeverity?.Information ?? 2)
      : (vscode.DiagnosticSeverity?.Error ?? 0);
    const diagnostic = new vscode.Diagnostic(range, issue.message, severity);
    diagnostic.source = issue.ruleId ? "FC Lint" : "FC Format";
    const code = issue.code ?? issue.ruleId ?? "config-error";
    diagnostic.code = code;
    if (issue.ruleId && vscode.Uri?.file) {
      try {
        const path = require("node:path");
        const docs = path.resolve(__dirname, "..", "docs", "LINTING.md");
        diagnostic.codeDescription = { href: vscode.Uri.file(docs) };
      } catch {
        // no codeDescription
      }
    }
    if (issue.fix && typeof issue.fix === "object") {
      diagnostic.fcFix = issue.fix;
    }
    if (issue.ruleId) {
      diagnostic.fcRuleId = issue.ruleId;
    }
    return diagnostic;
  }

  function publish(document, issues) {
    const diagnostics = issues.map((issue) => toDiagnostic(document, issue));
    collection.set(document.uri, diagnostics);
    onPublish?.(document, diagnostics, issues);
  }

  function clear(document) {
    collection.delete(document.uri);
    onPublish?.(document, [], []);
  }

  function refresh(document) {
    if (!isFcDocument(document) || document.isClosed) {
      collection.delete(document.uri);
      return;
    }

    try {
      const config = configResolver.getResolvedConfig(document.uri.fsPath, document);

      if (config.ignored) {
        collection.delete(document.uri);
        onPublish?.(document, [], [], { ignored: true });
        return;
      }

      const kind = extname(document.uri.fsPath).slice(1).toLowerCase();
      const parseResult = core.parseSource(document.getText(), kind);
      const allIssues = [...parseResult.diagnostics];

      const vsConfig = vscode?.workspace?.getConfiguration ? vscode.workspace.getConfiguration("fc-format", document.uri) : null;
      const linterEnabled = vsConfig?.get("linter.enabled") === true;

      if (linterEnabled) {
        const lintResult = core.lintDocument
          ? core.lintDocument(parseResult, document.getText(), {}, document.uri.fsPath)
          : core.lintSource?.(document.getText(), {}, document.uri.fsPath);
        if (lintResult?.diagnostics) {
          allIssues.push(...lintResult.diagnostics);
        }
      }

      publish(document, allIssues);
    } catch (error) {
      const message = String(error.message ?? error);
      log?.(`diagnostics failed for ${document.uri.fsPath}: ${message}`);
      publish(document, [{ code: "config-error", message, start: 0 }]);
    }
  }

  function refreshOpenDocuments() {
    configResolver.clear();

    for (const document of vscode.workspace.textDocuments) {
      refresh(document);
    }
  }

  function cancel(document) {
    const key = document.uri.toString();
    const timer = timers.get(key);

    if (timer) {
      clearTimeout(timer);
      timers.delete(key);
    }

    collection.delete(document.uri);
  }

  function schedule(document) {
    if (!isFcDocument(document)) {
      return;
    }

    const key = document.uri.toString();
    const earlier = timers.get(key);

    if (earlier) {
      clearTimeout(earlier);
    }

    const capturedVersion = typeof document.version === "number" ? document.version : null;
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      // The document changed while the debounce ran: re-debounce against
      // the fresh text instead of publishing the stale capture.
      if (capturedVersion !== null && document.version !== capturedVersion) {
        schedule(document);
        return;
      }
      refresh(document);
    }, delayMs));
  }

  function dispose() {
    for (const timer of timers.values()) {
      clearTimeout(timer);
    }
    timers.clear();
  }

  return { collection, toDiagnostic, publish, clear, refresh, schedule, cancel, refreshOpenDocuments, dispose };
}

module.exports = { createDiagnostics };
