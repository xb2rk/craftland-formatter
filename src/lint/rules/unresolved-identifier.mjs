/**
 * @fileoverview unresolved-identifier (Tier B, warn): qualified roots and
 * (when foundational scope resolved) bare capitalized names that resolve
 * nowhere; lowercase names only when declared-but-not-visible (scope leak).
 * Silent for the whole file when any import is unresolved.
 * Compiler parity: Error_IdentifierUndefined.
 */

import {
  importedScope,
  ownFlatSymbols,
  parseSignatureParams,
  tokensInRange,
} from "../scope.mjs";

const KEYWORDS = new Set([
  "if", "else", "while", "for", "return", "var", "func", "event", "graph",
  "enum", "tuple", "component", "define", "alias", "import", "as", "from",
  "out", "in", "new", "true", "false", "null", "nil", "async", "partial", "static",
]);

/**
 * Lexical scopes: function params (whole function span), per-block vars
 * (visible after declaration), for-loop variables (loop span).
 * @param {object} context @param {readonly object[]} tokens syntax tokens
 * @returns {{ scopes: {start:number,end:number,names:Map<string,number>}[],
 *             allLocalNames: Set<string>, declTokenStarts: Set<number> }}
 */
function buildScopes(context, tokens) {
  const scopes = [];
  const allLocalNames = new Set();
  const declTokenStarts = new Set();
  const codeBlocks = [];

  const visit = (node) => {
    if (node.kind === "FuncType") {
      for (const p of parseSignatureParams(tokensInRange(tokens, node.start, node.end))) {
        declTokenStarts.add(p.nameToken.start);
      }
    }
    if (node.kind === "Function" || node.kind === "EventListener" || node.kind === "AnonymousFunction") {
      const names = new Map();
      const signature = node.children.find((c) => c.kind === "Signature");
      if (signature) {
        for (const p of parseSignatureParams(tokensInRange(tokens, signature.start, signature.end))) {
          names.set(p.name, p.nameToken.start);
          allLocalNames.add(p.name);
          declTokenStarts.add(p.nameToken.start);
        }
      }
      scopes.push({ start: node.start, end: node.end, names });
    }
    if (node.kind === "CodeBlock") codeBlocks.push(node);
    if (node.kind === "ForStatement") {
      const header = node.children?.[0];
      if (header) {
        const names = new Map();
        for (const tok of tokensInRange(tokens, header.start, header.end)) {
          if (tok.text === "in" || tok.text === "=" || tok.text === "(") break;
          if (tok.kind === "IDENTIFIER") {
            names.set(tok.text, tok.start);
            allLocalNames.add(tok.text);
            declTokenStarts.add(tok.start);
          }
        }
        if (names.size > 0) scopes.push({ start: node.start, end: node.end, names });
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(context.tree);

  for (let i = 0; i + 1 < tokens.length; i += 1) {
    if (tokens[i].text !== "var" || tokens[i + 1].kind !== "IDENTIFIER") continue;
    const declTok = tokens[i + 1];
    let innermost = null;
    for (const block of codeBlocks) {
      if (declTok.start >= block.start && declTok.end <= block.end) {
        if (!innermost || block.end - block.start < innermost.end - innermost.start) innermost = block;
      }
    }
    allLocalNames.add(declTok.text);
    declTokenStarts.add(declTok.start);
    if (innermost) {
      let scope = scopes.find((s) => s.start === innermost.start && s.end === innermost.end);
      if (!scope) {
        scope = { start: innermost.start, end: innermost.end, names: new Map() };
        scopes.push(scope);
      }
      if (!scope.names.has(declTok.text)) scope.names.set(declTok.text, declTok.start);
    }
  }
  return { scopes, allLocalNames, declTokenStarts };
}

function isVisible(scopes, name, offset) {
  for (const scope of scopes) {
    if (offset < scope.start || offset >= scope.end) continue;
    const declAt = scope.names.get(name);
    if (declAt !== undefined && declAt < offset) return true;
  }
  return false;
}

/** @type {import("../engine.mjs").LintRule} */
export const unresolvedIdentifier = {
  id: "unresolved-identifier",
  description: "Disallow qualified names whose root cannot be resolved to an import or declaration.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: "Error_IdentifierUndefined" },

  create(context) {
    return {
      File() {
        if (!context.filePath) return;
        const tokens = context.syntax;
        const scope = importedScope(context);
        if (scope.unresolvedImports.length > 0) return;

        const knownRoots = new Set(scope.byAlias.keys());
        for (const name of scope.exportedNames) knownRoots.add(name);
        for (const name of ownFlatSymbols(context).keys()) knownRoots.add(name);

        for (let i = 0; i + 2 < tokens.length; i += 1) {
          const root = tokens[i];
          if (root.kind !== "IDENTIFIER") continue;
          if (!/^[A-Z]/.test(root.text) || KEYWORDS.has(root.text)) continue;
          if (tokens[i + 1].text !== ".") continue;
          if (i > 0 && tokens[i - 1].text === ".") continue;
          if (knownRoots.has(root.text)) continue;
          context.report({ token: root, message: `Unresolved identifier '${root.text}'.` });
        }

        if (!scope.foundationalResolved) return;
        const { scopes, allLocalNames, declTokenStarts } = buildScopes(context, tokens);
        const typeTokenStarts = new Set();
        const collectTypeTokens = (node) => {
          if (node.kind === "Signature") {
            for (const p of parseSignatureParams(tokensInRange(tokens, node.start, node.end))) {
              typeTokenStarts.add(p.typeToken.start);
            }
          }
          for (const child of node.children ?? []) collectTypeTokens(child);
        };
        collectTypeTokens(context.tree);
        for (let i = 0; i + 2 < tokens.length; i += 1) {
          if (tokens[i].text === "var" && tokens[i + 2]?.kind === "IDENTIFIER") {
            typeTokenStarts.add(tokens[i + 2].start);
          }
        }

        for (let i = 0; i < tokens.length; i += 1) {
          const tok = tokens[i];
          if (tok.kind !== "IDENTIFIER") continue;
          if (tok.text === "_") continue;
          if (KEYWORDS.has(tok.text)) continue;
          const prev = tokens[i - 1];
          if (declTokenStarts.has(tok.start)) continue;
          if (typeTokenStarts.has(tok.start)) continue;
          if (prev?.text === ".") continue;
          if (tokens[i + 1]?.text === ".") continue;
          if (prev?.text === "func" || prev?.text === "event" || prev?.text === "var" || prev?.text === "for") continue;
          if (knownRoots.has(tok.text) || scope.typeNames.has(tok.text)) continue;
          if (isVisible(scopes, tok.text, tok.start)) continue;
          const capitalized = /^[A-Z]/.test(tok.text);
          if (!capitalized && !allLocalNames.has(tok.text)) continue;
          context.report({ token: tok, message: `Unresolved identifier '${tok.text}'.` });
        }
      },
    };
  },
};
