/**
 * @fileoverview Checker rule: type-mismatch
 *
 * Flags literal assignments whose literal kind cannot match the
 * declared scalar type: `var x int = "hello"`, and assignments to a
 * uniquely-declared scalar variable in the same function. The compiler
 * rejects the declaration form (Error_AssignmentTypeNotMatch,
 * probe-verified 2026-12-12) → Tier A for the cases this lite checker
 * can prove. Non-literal values, generic types, member targets, and
 * variables declared more than once in a function are out of scope.
 */

import { literalCompatible, literalKindAt, parseSignatureParams, syntaxTokens, tokensInRange } from "../scope.mjs";


/** @type {import("../../types/lint.js").LintRule} */
export const typeMismatch = {
  id: "type-mismatch",
  description: "Disallow literal assignments incompatible with the declared scalar type.",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

  create(context) {
    const tokens = syntaxTokens(context);
    return {
      Function(node) {
        const signature = (node.children ?? []).find((c) => c.kind === "Signature");
        const body = (node.children ?? []).find((c) => c.kind === "CodeBlock");
        if (!body) return;
        const bodyTokens = tokensInRange(tokens, body.start, body.end);
        /** @type {Map<string, string>} variable -> declared scalar type */
        const declared = new Map();
        /** @type {Set<string>} names declared more than once (ambiguous) */
        const ambiguous = new Set();
        const declare = (name, type) => {
          if (declared.has(name) && declared.get(name) !== type) ambiguous.add(name);
          else if (!ambiguous.has(name)) declared.set(name, type);
        };
        if (signature) {
          for (const p of parseSignatureParams(tokensInRange(tokens, signature.start, signature.end))) {
            declare(p.name, p.type);
          }
        }

        // NOTE: no return-literal check here. The differential probe
        // (scripts/probe-lint-vs-compiler.mjs, case return-type-mismatch)
        // proved the real compiler ACCEPTS `return "hello"` in an
        // int function, so flagging it would be a false positive
        // against compiler semantics. Revisit only with new evidence.
        const reportIfMismatch = (targetToken, type, valueIndex) => {
          const kind = literalKindAt(tokens, valueIndex);
          if (!kind) return;
          if (literalCompatible(type, kind)) return;
          const valueToken = tokens[valueIndex]?.text === "-" || tokens[valueIndex]?.text === "+"
            ? tokens[valueIndex + 1]
            : tokens[valueIndex];
          context.report({
            token: valueToken ?? targetToken,
            message: `Type mismatch: expected ${type}, actual ${kind}.`,
          });
        };

        for (let i = 0; i < bodyTokens.length; i++) {
          const tok = bodyTokens[i];
          const globalIdx = tokens.indexOf(tok);
          // var <name> = <literal> (inferred type recorded for later assignments)
          if (tok.text === "var" && tokens[globalIdx + 2]?.text === "=") {
            const name = tokens[globalIdx + 1]?.text;
            const kind = literalKindAt(tokens, globalIdx + 3);
            if (name && kind) declare(name, kind);
            continue;
          }
          // var <name> <Type> = <literal>
          if (tok.text === "var" && tokens[globalIdx + 3]?.text === "=") {
            const name = tokens[globalIdx + 1]?.text;
            const type = tokens[globalIdx + 2]?.text;
            if (name && type) {
              declare(name, type);
              reportIfMismatch(tokens[globalIdx + 1], type, globalIdx + 4);
            }
            continue;
          }
          // <name> = <literal> at a statement boundary: previous syntax
          // token ends a statement/block or starts a line.
          if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "=") {
            const prev = bodyTokens[i - 1];
            const atBoundary = !prev || prev.text === ";" || prev.text === "{" || prev.text === "}" ||
              prev.line !== tok.line;
            if (!atBoundary) continue;
            const type = declared.get(tok.text);
            if (!type || ambiguous.has(tok.text)) continue;
            reportIfMismatch(tok, type, globalIdx + 2);
          }
        }

        // Binary literal operands: literal `1 + "s"` is rejected by
        // the compiler (AssignmentTypeNotMatch family, probe-verified).
        // Identifier operands are NOT judged here: in a concat chain
        // (`"id=" + mutationId + " at row=" + rowIndex`) the immediate
        // left token of the second '+' is an identifier whose category
        // says nothing about the accumulated expression type, and
        // string-first concatenation is legal FC in shipping code.
        const operandCategory = (tokIdx) => {
          const kind = literalKindAt(tokens, tokIdx);
          if (!kind) return null;
          return kind === "string" ? "string" : "number";
        };
        for (let i = 0; i < bodyTokens.length; i++) {
          const op = bodyTokens[i];
          if (op.text !== "+" && op.text !== "-" && op.text !== "*" && op.text !== "/") continue;
          const globalIdx = tokens.indexOf(op);
          // Left operand is the immediately preceding token; a leading
          // unary minus belongs to the left literal (`-1 + "s"`), which
          // literalKindAt on the operand start already accounts for by
          // classifying the token before the operator only when it is a
          // literal/identifier itself.
          const leftTok = tokens[globalIdx - 1];
          if (!leftTok) continue;
          const leftIdx = leftTok.text === "-" && tokens[globalIdx - 2]
            ? globalIdx - 2
            : globalIdx - 1;
          const left = operandCategory(leftIdx);
          if (!left) continue;
          const rightStart = tokens[globalIdx + 1]?.text === "-" || tokens[globalIdx + 1]?.text === "+"
            ? globalIdx + 1
            : globalIdx + 1;
          const right = operandCategory(rightStart);
          if (!right) continue;
          // Only numeric-left + string-right is a compiler rejection;
          // string-first concatenation is legal FC (see header note).
          if (!(left === "number" && right === "string")) continue;
          context.report({
            token: op,
            message: `Type mismatch: operator '${op.text}' between ${left} and ${right} operands.`,
          });
        }
      },
    };
  },
};
