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

function settingsFingerprint(editorSettings) {
  const keys = Object.keys(editorSettings).sort();
  if (keys.length === 0) return "";
  return keys.map((key) => key + "=" + JSON.stringify(editorSettings[key])).join("&");
}

/**
 * Resolved-config cache over the core resolver: layers VSCode settings
 * (only explicitly-set values, via inspect precedence) and the editor's
 * formatting options under project config resolution, cached per file +
 * fallback indent + explicit setting values.
 */
function createConfigResolver(vscode, core) {
  const configCache = new Map();

  function getResolvedConfig(fsPath, document = null, formattingOptions = null) {
    const fallbackIndent = extractFallbackIndent(formattingOptions);
    const editorSettings = extractVsCodeSettings(vscode, document);
    const cacheKey = fsPath + ":" + (fallbackIndent?.style ?? "") + ":" + (fallbackIndent?.size ?? "") + ":" + settingsFingerprint(editorSettings);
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
