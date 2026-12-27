/**
 * @fileoverview Declaration extraction from a v2 file unit.
 *
 * One AST walker produces DeclRecords (with node + name-token refs) that
 * feed both the editor-facing SymbolNode DTO tree (`extractSymbols`,
 * same shape/details as v1) and the resolve name tables used by queries
 * and (later) lint — replacing v1's three separate token walks.
 *
 * @typedef {{
 *   name: string,
 *   symbolKind: string,
 *   node: import("../syntax/ast.mjs").SyntaxNode,
 *   nameToken: import("../lex/tokens.mjs").Token,
 *   parentName?: string,
 *   children: DeclRecord[]
 * }} DeclRecord
 */

import {
  findDocComment,
  formatTokenSequence,
  makeRange,
  tokensInSpan,
} from "../resolve/tokens.mjs";

/** @param {import("../resolve/project.mjs").FileUnit} unit @param {object} node */
function spanTokens(unit, node) {
  return tokensInSpan(unit.tokens, node.start, node.end, true);
}

/** First syntax token after `keyword` within the node's tokens. */
function tokenAfterKeyword(tokens, keyword) {
  const index = tokens.findIndex((t) => t.text === keyword);
  return index >= 0 ? tokens[index + 1] ?? null : null;
}

/** Skip decorator child spans; return remaining tokens of the node. */
function tokensOutsideDecorators(unit, node) {
  const decoratorSpans = node.children.filter((c) => c.kind === "Decorator");
  return spanTokens(unit, node).filter((token) =>
    !decoratorSpans.some((d) => token.start >= d.start && token.end <= d.end));
}

/**
 * Join a possibly-dotted name starting at `firstIndex` until `(`,
 * e.g. event `Domain.Name` — improvement over v1's first-segment-only.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 * @param {number} firstIndex
 * @returns {string}
 */
function dottedName(tokens, firstIndex) {
  let name = tokens[firstIndex]?.text ?? "";
  for (let i = firstIndex + 1; i + 1 < tokens.length; i += 1) {
    if (tokens[i].text === "." && tokens[i + 1].text !== "(") {
      name += "." + tokens[i + 1].text;
      i += 1;
    } else {
      break;
    }
  }
  return name;
}

/**
 * @param {string} name @param {string} symbolKind @param {object} node
 * @param {import("../lex/tokens.mjs").Token} nameToken
 * @param {string} [parentName]
 * @returns {DeclRecord}
 */
function record(name, symbolKind, node, nameToken, parentName) {
  return { name, symbolKind, node, nameToken, parentName, children: [] };
}

function functionDecl(unit, node, parentName) {
  const tokens = spanTokens(unit, node);
  const funcIndex = tokens.findIndex((t) => t.text === "func");
  if (funcIndex < 0 || !tokens[funcIndex + 1]) return null;
  return record(dottedName(tokens, funcIndex + 1), "Function", node, tokens[funcIndex + 1], parentName);
}

function eventDecl(unit, node, parentName) {
  const tokens = spanTokens(unit, node);
  const eventIndex = tokens.findIndex((t) => t.text === "event");
  if (eventIndex < 0 || !tokens[eventIndex + 1]) return null;
  return record(dottedName(tokens, eventIndex + 1), "EventListener", node, tokens[eventIndex + 1], parentName);
}

function fieldDecl(unit, node, parentName) {
  const tokens = tokensOutsideDecorators(unit, node);
  if (tokens.length === 0) return null;
  return record(tokens[0].text, "Property", node, tokens[0], parentName);
}

function memberDecls(unit, blockNode, parentName) {
  const out = [];
  for (const member of blockNode.children) {
    let decl = null;
    if (member.kind === "Function") decl = functionDecl(unit, member, parentName);
    else if (member.kind === "EventListener") decl = eventDecl(unit, member, parentName);
    else if (member.kind === "Field" || member.kind === "Property") decl = fieldDecl(unit, member, parentName);
    if (decl) out.push(decl);
  }
  return out;
}

function blockOfKind(node, kind) {
  return node.children.find((c) => c.kind === kind) ?? null;
}

/**
 * Walk the AST into declaration records (document order).
 * @param {import("../resolve/project.mjs").FileUnit} unit
 * @returns {DeclRecord[]}
 */
export function extractDeclarations(unit) {
  if (!unit?.tree) return [];
  const declarations = [];

  for (const child of unit.tree.children) {
    if (child.kind === "Graph") {
      const tokens = spanTokens(unit, child);
      const graphIndex = tokens.findIndex((t) => t.text === "graph");
      const nameToken = graphIndex >= 0 ? tokens[graphIndex + 1] : null;
      if (!nameToken) continue;
      const decl = record(nameToken.text, "Graph", child, nameToken);
      const block = blockOfKind(child, "GraphBlock") ?? blockOfKind(child, "DeclarationBlock");
      if (block) decl.children = memberDecls(unit, block, nameToken.text);
      declarations.push(decl);
      continue;
    }

    if (child.kind === "Enum") {
      const nameToken = tokenAfterKeyword(spanTokens(unit, child), "enum");
      if (!nameToken) continue;
      const decl = record(nameToken.text, "Enum", child, nameToken);
      const block = blockOfKind(child, "DeclarationBlock");
      if (block) {
        for (const member of block.children) {
          if (member.kind !== "EnumMember") continue;
          const tokens = tokensOutsideDecorators(unit, member);
          if (tokens.length) decl.children.push(record(tokens[0].text, "EnumMember", member, tokens[0], nameToken.text));
        }
      }
      declarations.push(decl);
      continue;
    }

    if (child.kind === "Tuple" || child.kind === "Component") {
      const keyword = child.kind === "Tuple" ? "tuple" : "component";
      const nameToken = tokenAfterKeyword(spanTokens(unit, child), keyword);
      if (!nameToken) continue;
      const decl = record(nameToken.text, child.kind, child, nameToken);
      const block = blockOfKind(child, "DeclarationBlock");
      if (block) decl.children = memberDecls(unit, block, nameToken.text);
      declarations.push(decl);
      continue;
    }

    if (child.kind === "TypeDefine" || child.kind === "FuncPointDefine") {
      const nameToken = tokenAfterKeyword(spanTokens(unit, child), "define");
      if (nameToken) declarations.push(record(nameToken.text, "Define", child, nameToken));
      continue;
    }

    if (child.kind === "AliasDefine") {
      const nameToken = tokenAfterKeyword(spanTokens(unit, child), "alias");
      if (nameToken) declarations.push(record(nameToken.text, "Alias", child, nameToken));
      continue;
    }

    if (child.kind === "Function") {
      const decl = functionDecl(unit, child, undefined);
      if (decl) declarations.push(decl);
      continue;
    }

    if (child.kind === "EventListener") {
      const decl = eventDecl(unit, child, undefined);
      if (decl) declarations.push(decl);
    }
  }

  return declarations;
}

/** Header tokens of a function/event node (up to its body block). */
function headerTokens(unit, node) {
  const block = blockOfKind(node, "CodeBlock");
  const end = block ? block.start : node.end;
  return tokensInSpan(unit.tokens, node.start, end, true);
}

function paramsAndReturn(header) {
  const open = header.findIndex((t) => t.text === "(");
  let close = -1;
  let depth = 0;
  for (let i = open; i < header.length && open >= 0; i += 1) {
    if (header[i].text === "(") depth += 1;
    else if (header[i].text === ")") {
      depth -= 1;
      if (depth === 0) { close = i; break; }
    }
  }
  const params = open >= 0 && close > open
    ? formatTokenSequence(header.slice(open + 1, close))
    : "";
  const returnType = close >= 0 ? formatTokenSequence(header.slice(close + 1)) : "";
  return { params, returnType };
}

/**
 * Build one SymbolNode DTO from a declaration record.
 * @param {import("../resolve/project.mjs").FileUnit} unit
 * @param {DeclRecord} decl
 * @returns {object}
 */
function toSymbol(unit, decl) {
  const tokens = spanTokens(unit, decl.node);
  const first = tokens[0] ?? decl.nameToken;
  const last = tokens.at(-1) ?? decl.nameToken;
  const base = {
    name: decl.name,
    kind: decl.symbolKind,
    detail: "",
    docComment: findDocComment(unit.tokens, decl.node.start),
    range: makeRange(first, last),
    selectionRange: makeRange(decl.nameToken),
    parentName: decl.parentName,
  };

  switch (decl.symbolKind) {
    case "Graph": {
      const graphIndex = tokens.findIndex((t) => t.text === "graph");
      const modifiers = formatTokenSequence(tokens.slice(0, graphIndex));
      base.detail = modifiers ? `${modifiers} graph` : "graph";
      base.children = decl.children.map((c) => toSymbol(unit, c));
      return base;
    }
    case "Function": {
      const { params, returnType } = paramsAndReturn(headerTokens(unit, decl.node));
      base.detail = returnType ? `(${params}) : ${returnType}` : `(${params})`;
      base.signature = { params, returnType };
      return base;
    }
    case "EventListener": {
      const { params } = paramsAndReturn(headerTokens(unit, decl.node));
      base.detail = `event (${params})`;
      base.signature = { params, returnType: "" };
      return base;
    }
    case "Property": {
      const rest = tokensOutsideDecorators(unit, decl.node).slice(1);
      base.detail = formatTokenSequence(rest);
      return base;
    }
    case "Enum": {
      base.detail = "enum";
      base.children = decl.children.map((c) => toSymbol(unit, c));
      return base;
    }
    case "EnumMember": {
      const rest = tokensOutsideDecorators(unit, decl.node).slice(1);
      base.detail = rest.map((t) => t.text).join(" ");
      return base;
    }
    case "Tuple":
    case "Component": {
      base.detail = decl.symbolKind === "Tuple" ? "tuple" : "component";
      base.children = decl.children.map((c) => toSymbol(unit, c));
      return base;
    }
    case "Define": {
      const defineIndex = tokens.findIndex((t) => t.text === "define");
      const detail = formatTokenSequence(tokens.slice(defineIndex + 2));
      base.detail = detail ? `define : ${detail}` : "define";
      return base;
    }
    case "Alias": {
      const aliasIndex = tokens.findIndex((t) => t.text === "alias");
      const detail = formatTokenSequence(tokens.slice(aliasIndex + 2));
      base.detail = detail ? `alias : ${detail}` : "alias";
      return base;
    }
    default:
      return base;
  }
}

/**
 * Extract the editor-facing symbol tree for one file unit.
 * @param {import("../resolve/project.mjs").FileUnit} unit
 * @returns {object[]}
 */
export function extractSymbols(unit) {
  return extractDeclarations(unit).map((decl) => toSymbol(unit, decl));
}

/**
 * Flatten a symbol tree into a name -> node map (last wins, v1 semantics).
 * @param {readonly object[]} symbols
 * @returns {Map<string, object>}
 */
export function flattenSymbols(symbols) {
  const map = new Map();
  const visit = (node) => {
    map.set(node.name, node);
    for (const child of node.children ?? []) visit(child);
  };
  for (const symbol of symbols) visit(symbol);
  return map;
}

const FOLD_BLOCK_KINDS = new Set(["GraphBlock", "CodeBlock", "DeclarationBlock", "SwitchBlock"]);

/**
 * Folding ranges: multiline block comments, the imports block, and
 * brace blocks (SwitchBlock included — improvement over v1).
 * @param {import("../resolve/project.mjs").FileUnit} unit
 * @returns {{ startLine: number, endLine: number, kind?: string }[]}
 */
export function extractFoldingRanges(unit) {
  if (!unit?.tree) return [];
  const ranges = [];
  const tokens = unit.tokens;

  for (const token of tokens) {
    if (token.kind === "COMMENT" && token.endLine > token.line) {
      ranges.push({ startLine: token.line - 1, endLine: token.endLine - 1, kind: "comment" });
    }
  }

  const imports = unit.tree.children.filter((c) => c.kind === "Import");
  if (imports.length >= 2) {
    const first = tokensInSpan(tokens, imports[0].start, imports[0].end, true)[0];
    const lastSpan = tokensInSpan(tokens, imports.at(-1).start, imports.at(-1).end, true);
    const last = lastSpan.at(-1);
    if (first && last && last.endLine > first.line) {
      ranges.push({ startLine: first.line - 1, endLine: last.endLine - 1, kind: "imports" });
    }
  }

  const visit = (node) => {
    if (FOLD_BLOCK_KINDS.has(node.kind)) {
      const blockTokens = tokensInSpan(tokens, node.start, node.end, true);
      const open = blockTokens.find((t) => t.text === "{");
      const close = [...blockTokens].reverse().find((t) => t.text === "}");
      if (open && close && close.endLine > open.line) {
        ranges.push({ startLine: open.line - 1, endLine: close.endLine - 1 });
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(unit.tree);

  return ranges;
}
