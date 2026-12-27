"use strict";

/** Virtual-document scheme used for preview/explainConfig results. */
const PREVIEW_SCHEME = "fcfmt-preview";

function isFcDocument(document) {
  return document?.uri?.scheme === "file" && /\.(fcg|fcc)$/i.test(document.uri.fsPath);
}

/** Convert a core SymbolNode to a VS Code DocumentSymbol with hierarchy. */
function toVsCodeSymbol(symbol, vscode) {
  // Fallback numbers correspond to Microsoft LSP SymbolKind specification values
  // for reliable testing in headless Node environments without active VS Code UI runtime.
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

  const range = new vscode.Range(
    new vscode.Position(Math.max(0, (symbol.range?.line ?? 1) - 1), Math.max(0, symbol.range?.column ?? 0)),
    new vscode.Position(Math.max(0, (symbol.range?.endLine ?? 1) - 1), Math.max(0, symbol.range?.endColumn ?? 0))
  );

  const selectionRange = new vscode.Range(
    new vscode.Position(Math.max(0, (symbol.selectionRange?.line ?? 1) - 1), Math.max(0, symbol.selectionRange?.column ?? 0)),
    new vscode.Position(Math.max(0, (symbol.selectionRange?.endLine ?? 1) - 1), Math.max(0, symbol.selectionRange?.endColumn ?? 0))
  );

  const vsSymbol = new vscode.DocumentSymbol(
    symbol.name,
    symbol.detail ?? "",
    kindMap[symbol.kind] ?? (vscode.SymbolKind?.Variable ?? 12),
    range,
    selectionRange
  );

  if (symbol.children && symbol.children.length > 0) {
    vsSymbol.children = symbol.children.map((child) => toVsCodeSymbol(child, vscode));
  }

  return vsSymbol;
}

module.exports = { PREVIEW_SCHEME, isFcDocument, toVsCodeSymbol };
