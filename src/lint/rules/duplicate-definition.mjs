/**
 * @fileoverview duplicate-definition (Tier A, error): two declarations
 * sharing one name in a single namespace — graph members / top-level
 * declarations, function parameters, and same-block `var`s (including a
 * top-body `var` redeclaring a parameter). Compiler parity:
 * Error_IdentifierRedefinition.
 */

import {
  ownSymbols,
  parseSignatureParams,
  tokensInRange,
} from "../scope.mjs";

/** @type {import("../engine.mjs").LintRule} */
export const duplicateDefinition = {
  id: "duplicate-definition",
  description: "Disallow two top-level declarations with the same name in one file (compiler Error_IdentifierRedefinition parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible", stockCode: "Error_IdentifierRedefinition" },

  create(context) {
    const checkFunctionScope = (node) => {
      const tokens = context.syntax;
      const signature = node.children.find((c) => c.kind === "Signature");
      const body = node.children.find((c) => c.kind === "CodeBlock");
      if (!body) return;

      const lambdaSpans = [];
      const collectLambdas = (n) => {
        if (n.kind === "AnonymousFunction" && n !== node) lambdaSpans.push(n);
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
      for (let i = 0; i + 1 < bodyTokens.length; i += 1) {
        if (bodyTokens[i].text !== "var") continue;
        const nameTok = bodyTokens[i + 1];
        if (nameTok.kind !== "IDENTIFIER" || inLambda(nameTok)) continue;
        let innermost = null;
        for (const block of codeBlocks) {
          if (nameTok.start >= block.start && nameTok.end <= block.end) {
            if (!innermost || block.end - block.start < innermost.end - innermost.start) innermost = block;
          }
        }
        if (!innermost) continue;
        let claimed = claimedByBlock.get(innermost);
        if (!claimed) {
          claimed = new Set();
          claimedByBlock.set(innermost, claimed);
        }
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
    };

    return {
      File() {
        const declarations = [];
        for (const symbol of ownSymbols(context)) {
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
              start: range?.start,
              end: range?.end,
              line: range?.line,
              column: range?.column,
              message: `Duplicate definition of '${decl.name}'.`,
            });
          } else {
            seen.set(decl.name, decl);
          }
        }
      },
      Function: checkFunctionScope,
      AnonymousFunction: checkFunctionScope,
    };
  },
};
