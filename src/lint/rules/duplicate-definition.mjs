/**
 * @fileoverview Checker rule: duplicate-definition
 *
 * Flags two declarations sharing one name in a single namespace:
 * top-level declarations (graph members in .fcg, header declarations
 * in .fcc) and, within one function, parameters and `var` declarations
 * (a var redeclaring a parameter is rejected by the compiler as
 * Error_IdentifierRedefinition — probe-verified 2026-12-12). Tier A.
 * Top-level names come from the symbol extractor; function-scope
 * names from signature params + var tokens (nested lambda bodies are
 * excluded — their declarations belong to the lambda scope).
 */

import { ownSymbols, parseSignatureParams, syntaxTokens, tokensInRange } from "../scope.mjs";

/** @type {import("../../types/lint.js").LintRule} */
export const duplicateDefinition = {
  id: "duplicate-definition",
  description: "Disallow two top-level declarations with the same name in one file (compiler Error_IdentifierRedefinition parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

  create(context) {
    return {
      File() {
        const symbols = ownSymbols(context);
        /** @type {any[]} declarations whose names compete in one namespace */
        const declarations = [];
        for (const symbol of symbols) {
          if (symbol.kind === "Graph") {
            for (const child of symbol.children ?? []) declarations.push(child);
          } else {
            declarations.push(symbol);
          }
        }
        const seen = new Map();
        for (const decl of declarations) {
          if (seen.has(decl.name)) {
            const range = decl.selectionRange ?? decl.range;
            context.report({
              start: range?.start?.offset ?? range?.start,
              end: range?.end?.offset ?? range?.end,
              line: range?.start?.line,
              column: range?.start?.column,
              message: `Duplicate definition of '${decl.name}'.`,
            });
          } else {
            seen.set(decl.name, decl);
          }
        }
      },

      Function(node) {
        const tokens = syntaxTokens(context);
        const signature = (node.children ?? []).find((c) => c.kind === "Signature");
        const body = (node.children ?? []).find((c) => c.kind === "CodeBlock");
        if (!body) return;

        // Per-block claiming: the compiler is block-scoped, so the same
        // name in sibling blocks is legal and must not flag. A name is
        // a duplicate only within one scope: the parameter list, one
        // CodeBlock's direct `var`s, or a top-body-block `var` that
        // redeclares a parameter (probe-verified rejection).
        const lambdaSpans = [];
        const collectLambdas = (n) => {
          if (n.kind === "FunctionExpression" && n !== node) lambdaSpans.push(n);
          for (const c of n.children ?? []) collectLambdas(c);
        };
        collectLambdas(node);
        const inLambda = (tok) => lambdaSpans.some((s) => tok.start >= s.start && tok.end <= s.end);

        const paramNames = new Map();
        if (signature) {
          for (const p of parseSignatureParams(tokensInRange(tokens, signature.start, signature.end))) {
            if (paramNames.has(p.name)) {
              context.report({
                token: p.nameToken,
                message: `Duplicate definition of '${p.name}' in the same function scope.`,
              });
            } else {
              paramNames.set(p.name, p.nameToken);
            }
          }
        }

        const codeBlocks = [];
        const collectBlocks = (n) => {
          if (n.kind === "CodeBlock") codeBlocks.push(n);
          for (const c of n.children ?? []) collectBlocks(c);
        };
        collectBlocks(body);

        const claimedByBlock = new Map();
        const bodyTokens = tokensInRange(tokens, body.start, body.end);
        for (let i = 0; i + 1 < bodyTokens.length; i++) {
          if (bodyTokens[i].text !== "var") continue;
          const nameTok = bodyTokens[i + 1];
          if (nameTok.kind !== "IDENTIFIER" || inLambda(nameTok)) continue;
          // Innermost block containing this declaration.
          let innermost = null;
          for (const block of codeBlocks) {
            if (nameTok.start >= block.start && nameTok.end <= block.end) {
              if (!innermost || block.end - block.start < innermost.end - innermost.start) innermost = block;
            }
          }
          if (!innermost) continue;
          let claimed = claimedByBlock.get(innermost);
          if (!claimed) { claimed = new Set(); claimedByBlock.set(innermost, claimed); }
          const shadowParam = innermost === body && paramNames.has(nameTok.text);
          if (claimed.has(nameTok.text) || shadowParam) {
            context.report({
              token: nameTok,
              message: `Duplicate definition of '${nameTok.text}' in the same function scope.`,
            });
          } else {
            claimed.add(nameTok.text);
          }
        }
      },
    };
  },
};
