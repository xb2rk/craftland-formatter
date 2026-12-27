"use strict";

// Generated from the OPTIONS registry (scripts/gen-config-artifacts.mjs);
// the Settings UI contribution in package.json is generated from the same
// source, so the inspected paths can never drift from the declared settings.
const { OPTION_PATHS } = require("../config-paths.generated.cjs");

function extractVsCodeSettings(vscode, document) {
  if (!vscode?.workspace?.getConfiguration) return {};
  const vsConfig = vscode.workspace.getConfiguration("fc-format", document?.uri);
  const settings = {};

  for (const path of OPTION_PATHS) {
    const inspect = vsConfig.inspect(path);
    if (inspect && (inspect.globalValue !== undefined || inspect.workspaceValue !== undefined || inspect.workspaceFolderValue !== undefined)) {
      const value = vsConfig.get(path);
      if (value !== undefined && value !== null) {
        settings[path] = value;
      }
    }
  }

  return settings;
}

function extractFallbackIndent(formattingOptions) {
  if (!formattingOptions) return null;
  return {
    style: formattingOptions.insertSpaces ? "space" : "tab",
    size: formattingOptions.tabSize ?? 2,
  };
}

/**
 * Resolved-config cache over the core resolver: layers VSCode settings
 * (only explicitly-set values, via inspect precedence) and the editor's
 * formatting options under project config resolution, cached per file +
 * fallback indent + settings shape.
 */
function createConfigResolver(vscode, core) {
  const configCache = new Map();

  function getResolvedConfig(fsPath, document = null, formattingOptions = null) {
    const fallbackIndent = extractFallbackIndent(formattingOptions);
    const editorSettings = extractVsCodeSettings(vscode, document);
    const cacheKey = fsPath + ":" + (fallbackIndent?.style ?? "") + ":" + (fallbackIndent?.size ?? "") + ":" + Object.keys(editorSettings).length;
    let cached = configCache.get(cacheKey);

    if (!cached) {
      cached = core.resolveConfig(fsPath, { editorSettings, fallbackIndent });
      configCache.set(cacheKey, cached);
    }

    return cached;
  }

  function clear() {
    configCache.clear();
  }

  return { getResolvedConfig, clear };
}

module.exports = { extractVsCodeSettings, extractFallbackIndent, createConfigResolver };
