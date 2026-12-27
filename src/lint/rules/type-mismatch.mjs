/**
 * @fileoverview type-mismatch (Tier A, error, literal scope):
 * literal values incompatible with the declared scalar type in
 * declarations, assignments (incl. member/index/call-result chains),
 * and call arguments. Non-literals belong to inferred-type-mismatch.
 * Compiler parity: Error_AssignmentTypeNotMatch.
 */

import {
  collectFunctionDeclared,
  collectMemberTypesFromTree,
  findMatchingToken,
  importedScope,
  literalCompatible,
  literalKindAt,
  ownFlatSymbols,
  ownSymbols,
  resolveTargetChain,
  signatureParamType,
  splitTopLevelParamsString,
  tokensInRange,
} from "../scope.mjs";

/** @type {import("../engine.mjs").LintRule} */
export const typeMismatch = {
  id: "type-mismatch",
  description: "Disallow literal assignments incompatible with the declared scalar type (compiler Error_AssignmentTypeNotMatch parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible", stockCode: "Error_AssignmentTypeNotMatch" },

  create(context) {
    const tokens = context.syntax;
    let cachedScope = null;
    const getScope = () => {
      if (cachedScope) return cachedScope;
      const scope = importedScope(context);
      collectMemberTypesFromTree(ownSymbols(context), scope.memberTypes);
      cachedScope = scope;
      return scope;
    };

    const checkFunction = (node) => {
      const body = node.children.find((c) => c.kind === "CodeBlock");
      if (!body) return;
      const { declared, ambiguous } = collectFunctionDeclared(tokens, node);
      const bodyTokens = tokensInRange(tokens, body.start, body.end);
      const scope = getScope();

      const signaturesBare = new Map();
      for (const [name, symbol] of ownFlatSymbols(context)) {
        if ((symbol.kind === "Function" || symbol.kind === "EventListener") && symbol.signature) {
          signaturesBare.set(name, symbol.signature);
        }
      }
      for (const [key, signatureObj] of scope.signatures) {
        if (!key.includes(".") && !signaturesBare.has(key)) signaturesBare.set(key, signatureObj);
      }

      const reportLiteral = (targetToken, expectedType, valueGlobalIdx) => {
        const kind = literalKindAt(tokens, valueGlobalIdx);
        if (!kind) return;
        const ok = expectedType === "Number"
          ? kind === "int" || kind === "float"
          : literalCompatible(expectedType, kind);
        if (ok) return;
        const valueToken = tokens[valueGlobalIdx]?.text === "-" || tokens[valueGlobalIdx]?.text === "+"
          ? tokens[valueGlobalIdx + 1]
          : tokens[valueGlobalIdx];
        context.report({
          token: valueToken ?? targetToken,
          message: `Type mismatch: expected ${expectedType}, actual ${kind}.`,
        });
      };

      for (let i = 0; i < bodyTokens.length; i += 1) {
        const tok = bodyTokens[i];
        const globalIdx = tokens.indexOf(tok);

        if (tok.text === "var" && tokens[globalIdx + 3]?.text === "=") {
          const type = tokens[globalIdx + 2]?.text;
          if (type) reportLiteral(tokens[globalIdx + 1], type, globalIdx + 4);
          continue;
        }
        if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "=") {
          const prev = bodyTokens[i - 1];
          const atBoundary = !prev || prev.text === ";" || prev.text === "{" || prev.text === "}" ||
            prev.line !== tok.line;
          if (atBoundary) {
            const type = declared.get(tok.text);
            if (type && !ambiguous.has(tok.text)) {
              reportLiteral(tok, type, globalIdx + 2);
            }
          }
          continue;
        }
        if (tok.kind === "IDENTIFIER") {
          const isChainStart = tokens[globalIdx + 1]?.text === "[" ||
            (tokens[globalIdx + 1]?.text === "." && tokens[globalIdx + 2]?.kind === "IDENTIFIER" && tokens[globalIdx + 3]?.text !== "(");
          if (isChainStart) {
            const resolved = resolveTargetChain(tokens, globalIdx + 1, declared.get(tok.text) ?? null, scope.memberTypes);
            if (resolved && tokens[resolved.nextIdx]?.text === "=") {
              reportLiteral(resolved.lastFieldToken ?? tok, resolved.type, resolved.nextIdx + 1);
            }
            continue;
          }
        }
        {
          const qualifiedCall = tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "." &&
            tokens[globalIdx + 2]?.kind === "IDENTIFIER" && tokens[globalIdx + 3]?.text === "(";
          const bareCallStart = tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "(" &&
            !(i > 0 && bodyTokens[i - 1].text === ".");
          if (qualifiedCall || bareCallStart) {
            const nameToken = qualifiedCall ? tokens[globalIdx + 2] : tok;
            const openIdx = qualifiedCall ? globalIdx + 3 : globalIdx + 1;
            const closeIdx = findMatchingToken(tokens, openIdx, "(", ")");
            if (closeIdx > 0) {
              const signatureObj = qualifiedCall
                ? scope.signatures.get(`${tok.text}.${nameToken.text}`)
                : signaturesBare.get(tok.text);
              const resolved = signatureObj?.returnType
                ? resolveTargetChain(tokens, closeIdx + 1, signatureObj.returnType, scope.memberTypes)
                : null;
              if (resolved && tokens[resolved.nextIdx]?.text === "=") {
                reportLiteral(resolved.lastFieldToken ?? nameToken, resolved.type, resolved.nextIdx + 1);
              }
            }
          }
        }
        const qualified = tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "." &&
          tokens[globalIdx + 2]?.kind === "IDENTIFIER" && tokens[globalIdx + 3]?.text === "(";
        const bare = tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "(" &&
          !(i > 0 && bodyTokens[i - 1].text === ".") &&
          !(i > 0 && (bodyTokens[i - 1].text === "func" || bodyTokens[i - 1].text === "event"));
        if (qualified || bare) {
          const nameToken = qualified ? tokens[globalIdx + 2] : tok;
          const openIdx = qualified ? globalIdx + 3 : globalIdx + 1;
          const signatureObj = qualified
            ? scope.signatures.get(`${tok.text}.${nameToken.text}`)
            : signaturesBare.get(tok.text);
          if (!signatureObj) continue;
          const paramTypes = (splitTopLevelParamsString(signatureObj.params) ?? [])
            .map((part) => signatureParamType(part));
          let depth = 0;
          let argPos = 0;
          let expectValue = true;
          for (let j = openIdx; j < tokens.length; j += 1) {
            const t = tokens[j];
            if (t.text === "(" || t.text === "[" || t.text === "{") { depth += 1; continue; }
            if (t.text === ")" || t.text === "]" || t.text === "}") {
              depth -= 1;
              if (depth === 0) break;
              continue;
            }
            if (depth !== 1) continue;
            if (t.text === ",") { argPos += 1; expectValue = true; continue; }
            if (!expectValue) continue;
            expectValue = false;
            const paramType = paramTypes[argPos];
            if (!paramType) continue;
            const kind = literalKindAt(tokens, j);
            if (!kind) continue;
            const ok = paramType === "Number"
              ? kind === "int" || kind === "float"
              : literalCompatible(paramType, kind);
            if (!ok) {
              const valueToken = t.text === "-" || t.text === "+" ? tokens[j + 1] : t;
              context.report({
                token: valueToken ?? nameToken,
                message: `Argument ${argPos + 1} to '${nameToken.text}' expects ${paramType}, actual ${kind}.`,
              });
            }
          }
        }
      }
    };

    return { Function: checkFunction, AnonymousFunction: checkFunction };
  },
};
