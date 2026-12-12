/**
 * @fileoverview Checker rule: unresolved-identifier
 *
 * Flags names that cannot be resolved: qualified roots (`Name.member`)
 * and — when the foundational libraries resolved — bare Capitalized
 * identifiers that are neither declared locally, imported, nor
 * foundational. The compiler rejects such code
 * (Error_IdentifierUndefined / Error_IdentifierUndefinedInDomain).
 *
 * Scoped resolution (Tier B): parameters are scoped to their function,
 * `var` declarations to their enclosing block (visible only after the
 * declaration), for-variables to their loop. Lowercase names are only
 * flagged when the name IS declared somewhere in the file but not
 * visible at the use site (scope leak / use-before-declaration class,
 * probe-verified against the compiler); wholly unknown lowercase
 * names are not flagged in this pass. When any import of the file
 * cannot be resolved through the indexer the rule stays silent
 * instead of flooding false positives.
 */

import { importedScope, ownFlatSymbols, parseSignatureParams, syntaxTokens, tokensInRange } from "../scope.mjs";

/**
 * Build lexical scopes for the file: one per function/lambda (its
 * parameters, spanning the whole function node) and one per code block
 * (the `var` declarations directly inside it, visible only after their
 * declaration offset). For-loop variables get a scope spanning the
 * whole ControlFlow node. The compiler is block-scoped
 * (probe-verified: using a var after its enclosing block fails with
 * Error_IdentifierUndefined), so visibility is containment + order.
 *
 * @param {import("../../types/lint.js").LintContext} context
 * @param {readonly any[]} tokens syntax tokens
 * @returns {{ scopes: Array<{ start: number, end: number, names: Map<string, number> }>, allLocalNames: Set<string> }}
 */
function buildScopes(context, tokens) {
  /** @type {Array<{ start: number, end: number, names: Map<string, number> }>} */
  const scopes = [];
  const allLocalNames = new Set();
  /** Token offsets that ARE declaration names (params, vars, for-vars). */
  const declTokenStarts = new Set();
  if (!context.tree) return { scopes, allLocalNames, declTokenStarts };

  const codeBlocks = [];
  const visit = (node) => {
    if (node.kind === "FunctionTypeSignature") {
      // Parameter names inside a function-TYPE declaration (e.g. a
      // Map<int, func(...) bool> field) are declarations, not uses.
      for (const p of parseSignatureParams(tokensInRange(tokens, node.start, node.end))) {
        declTokenStarts.add(p.nameToken.start);
      }
    }
    if (node.kind === "Function" || node.kind === "EventListener" || node.kind === "FunctionExpression") {
      const names = new Map();
      const signature = (node.children ?? []).find((c) => c.kind === "Signature");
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
    if (node.kind === "ControlFlow") {
      const first = tokensInRange(tokens, node.start, node.end)[0];
      if (first?.text === "for") {
        const forIdx = tokens.indexOf(first);
        // Loop variables: `for k, v in xs` declares both k and v;
        // numeric `for i = 0, ...` declares the single name before '='.
        const names = new Map();
        for (let j = forIdx + 1; j < tokens.length; j++) {
          const tok = tokens[j];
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

  // Direct `var` declarations per block: a var token belongs to the
  // innermost CodeBlock containing it.
  for (let i = 0; i + 1 < tokens.length; i++) {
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

/**
 * Whether `name` is visible at `offset` through any enclosing scope
 * (declared before the use for block vars; parameters always visible).
 *
 * @param {ReturnType<typeof buildScopes>["scopes"]} scopes
 * @param {string} name
 * @param {number} offset
 */
function isVisible(scopes, name, offset) {
  for (const scope of scopes) {
    if (offset < scope.start || offset >= scope.end) continue;
    const declAt = scope.names.get(name);
    if (declAt !== undefined && declAt < offset) return true;
  }
  return false;
}

const KEYWORDS = new Set([
  "if", "else", "while", "for", "return", "var", "func", "event", "graph",
  "enum", "tuple", "component", "define", "alias", "import", "as", "from",
  "out", "in", "new", "true", "false", "null", "nil", "async", "partial", "static",
]);

/** @type {import("../../types/lint.js").LintRule} */
export const unresolvedIdentifier = {
  id: "unresolved-identifier",
  description: "Disallow qualified names whose root cannot be resolved to an import or declaration.",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible" },

  create(context) {
    return {
      File() {
        if (!context.filePath) return;
        const tokens = syntaxTokens(context);
        const scope = importedScope(context);
        // Unresolvable imports may own the missing root (engine libraries
        // in headless environments) — stay silent for the whole file.
        if (scope.unresolvedImports.length > 0) return;

        const knownRoots = new Set(scope.byAlias.keys());
        for (const name of scope.exportedNames) knownRoots.add(name);
        for (const name of ownFlatSymbols(context).keys()) knownRoots.add(name);

        for (let i = 0; i + 2 < tokens.length; i++) {
          const root = tokens[i];
          if (root.kind !== "IDENTIFIER") continue;
          if (!/^[A-Z]/.test(root.text) || KEYWORDS.has(root.text)) continue;
          if (tokens[i + 1].text !== ".") continue;
          // Only the FIRST segment of a chain is a root: `A.B.C` checks A here;
          // B and C are reached with previous token "." and skipped below.
          if (i > 0 && tokens[i - 1].text === ".") continue;
          if (knownRoots.has(root.text)) continue;
          context.report({
            token: root,
            message: `Unresolved identifier '${root.text}'.`,
          });
        }

        // Bare identifiers: only when foundational libraries resolved,
        // so engine globals are known and headless CI stays silent
        // instead of flooding. Capitalized names must resolve through
        // file scope or an enclosing lexical scope; lowercase names
        // are flagged only when the name is declared somewhere in the
        // file but is not visible at this use site (scope leak).
        if (!scope.foundationalResolved) return;
        const { scopes, allLocalNames, declTokenStarts } = buildScopes(context, tokens);
        // Type-position tokens (parameter types, var-declared types) are
        // not value identifiers — never flag them in the bare branch.
        const typeTokenStarts = new Set();
        const collectTypeTokens = (node) => {
          if (node.kind === "Signature") {
            for (const p of parseSignatureParams(tokensInRange(tokens, node.start, node.end))) {
              typeTokenStarts.add(p.typeToken.start);
            }
          }
          for (const child of node.children ?? []) collectTypeTokens(child);
        };
        if (context.tree) collectTypeTokens(context.tree);
        for (let i = 0; i + 2 < tokens.length; i++) {
          if (tokens[i].text === "var" && tokens[i + 2]?.kind === "IDENTIFIER") {
            typeTokenStarts.add(tokens[i + 2].start);
          }
        }
        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i];
          if (tok.kind !== "IDENTIFIER") continue;
          if (tok.text === "_") continue; // discard pattern, not a variable
          if (KEYWORDS.has(tok.text)) continue;
          const prev = tokens[i - 1];
          if (declTokenStarts.has(tok.start)) continue; // this token IS the declaration
          if (typeTokenStarts.has(tok.start)) continue; // type position, checked by unknown-type
          if (prev?.text === ".") continue; // member segment, handled above
          if (tokens[i + 1]?.text === ".") continue; // qualified root, handled above
          if (prev?.text === "func" || prev?.text === "event" || prev?.text === "var" || prev?.text === "for") continue; // declaration name
          if (knownRoots.has(tok.text) || scope.typeNames.has(tok.text)) continue;
          if (isVisible(scopes, tok.text, tok.start)) continue;
          const capitalized = /^[A-Z]/.test(tok.text);
          if (!capitalized && !allLocalNames.has(tok.text)) continue; // unknown lowercase: out of lite scope
          context.report({
            token: tok,
            message: `Unresolved identifier '${tok.text}'.`,
          });
        }
      },
    };
  },
};
