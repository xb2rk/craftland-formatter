/**
 * @fileoverview inferred-type-mismatch (Tier B, warn): non-literal
 * expressions judged by token-span inference against declared types.
 * Deliberately silent on returns, comparisons, and anything inference
 * cannot prove. Compiler parity family: Error_AssignmentTypeNotMatch.
 */

import {
  callArgTokenRanges,
  collectFunctionDeclared,
  collectMemberTypesFromTree,
  exprEndIndex,
  findMatchingToken,
  importedScope,
  inferExprType,
  literalCompatible,
  literalKindAt,
  ownFlatSymbols,
  ownSymbols,
  resolveTargetChain,
  signatureParamType,
  splitTopLevelParamsString,
  tokensInRange,
} from "../scope.mjs";

const SCALAR_TYPES = new Set(["int", "int64", "float", "string", "bool", "LocString"]);

function typesCompatible(expected, actual) {
  if (!actual) return true;
  if (expected === "Number") return actual === "int" || actual === "float" || actual === "Number";
  if (!SCALAR_TYPES.has(expected)) return true;
  const kindOf = (t) =>
    t === "int" || t === "int64" ? "int"
    : t === "float" ? "float"
    : t === "string" || t === "LocString" ? "string"
    : t === "bool" ? "bool"
    : null;
  const expectedKind = kindOf(expected);
  const actualKind = kindOf(actual);
  if (!expectedKind || !actualKind) return true;
  return literalCompatible(expectedKind, actualKind);
}

/** @type {import("../engine.mjs").LintRule} */
export const inferredTypeMismatch = {
  id: "inferred-type-mismatch",
  description: "Disallow assignments/call arguments whose inferred expression type mismatches the declared type (warn-tier typed inference).",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible", stockCode: "Error_AssignmentTypeNotMatch" },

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
      const scope = getScope();
      const { declared, ambiguous } = collectFunctionDeclared(tokens, node);
      const bodyTokens = tokensInRange(tokens, body.start, body.end);

      const signaturesBare = new Map();
      for (const [name, symbol] of ownFlatSymbols(context)) {
        if ((symbol.kind === "Function" || symbol.kind === "EventListener") && symbol.signature) {
          signaturesBare.set(name, symbol.signature);
        }
      }
      for (const [key, signatureObj] of scope.signatures) {
        if (!key.includes(".") && !signaturesBare.has(key)) signaturesBare.set(key, signatureObj);
      }
      const env = {
        declared,
        memberTypes: scope.memberTypes,
        signaturesQualified: scope.signatures,
        signaturesBare,
      };

      const reportedIssues = new Set();
      const checkExpr = (expectedType, valueStart, valueEnd, reportToken) => {
        if (literalKindAt(tokens, valueStart) && valueStart + 1 >= valueEnd) return;
        if (literalKindAt(tokens, valueStart) && tokens[valueStart]?.text !== "-" && tokens[valueStart + 1] && valueStart + 1 >= valueEnd) return;
        const inferred = inferExprType(tokens, valueStart, valueEnd, env);
        const stringTarget = expectedType === "string" || expectedType === "LocString";
        for (const issue of stringTarget ? [] : inferred.issues) {
          const key = `${issue.token.start}:${issue.message}`;
          if (reportedIssues.has(key)) continue;
          reportedIssues.add(key);
          context.report({ token: issue.token, message: issue.message });
        }
        if (inferred.issues.length > 0 || !expectedType) return;
        if (!typesCompatible(expectedType, inferred.type)) {
          context.report({
            token: reportToken,
            message: `Type mismatch: expected ${expectedType}, actual ${inferred.type}.`,
          });
        }
      };

      for (let i = 0; i < bodyTokens.length; i += 1) {
        const tok = bodyTokens[i];
        const globalIdx = tokens.indexOf(tok);

        if (tok.text === "var" && tokens[globalIdx + 2]?.text === "=") {
          checkExpr(null, globalIdx + 3, exprEndIndex(tokens, globalIdx + 3), tok);
          continue;
        }
        if (tok.text === "var" && tokens[globalIdx + 3]?.text === "=") {
          const type = tokens[globalIdx + 2]?.text;
          if (type) checkExpr(type, globalIdx + 4, exprEndIndex(tokens, globalIdx + 4), tokens[globalIdx + 1]);
          continue;
        }
        if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "=") {
          const prev = bodyTokens[i - 1];
          const atBoundary = !prev || prev.text === ";" || prev.text === "{" || prev.text === "}" ||
            prev.line !== tok.line;
          if (atBoundary) {
            const type = declared.get(tok.text);
            if (type && !ambiguous.has(tok.text)) {
              checkExpr(type, globalIdx + 2, exprEndIndex(tokens, globalIdx + 2), tok);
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
              checkExpr(resolved.type, resolved.nextIdx + 1, exprEndIndex(tokens, resolved.nextIdx + 1), resolved.lastFieldToken ?? tok);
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
                checkExpr(resolved.type, resolved.nextIdx + 1, exprEndIndex(tokens, resolved.nextIdx + 1), resolved.lastFieldToken ?? nameToken);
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
          const ranges = callArgTokenRanges(tokens, openIdx);
          if (!ranges) continue;
          const paramTypes = (splitTopLevelParamsString(signatureObj.params) ?? [])
            .map((part) => signatureParamType(part));
          ranges.forEach((range, pos) => {
            const paramType = paramTypes[pos];
            if (!paramType) return;
            if (literalKindAt(tokens, range.start) && range.start + 1 >= range.end) return;
            const inferred = inferExprType(tokens, range.start, range.end, env);
            for (const issue of inferred.issues) {
              const key = `${issue.token.start}:${issue.message}`;
              if (reportedIssues.has(key)) continue;
              reportedIssues.add(key);
              context.report({ token: issue.token, message: issue.message });
            }
            if (inferred.issues.length > 0) return;
            if (!typesCompatible(paramType, inferred.type)) {
              context.report({
                token: tokens[range.start],
                message: `Argument ${pos + 1} to '${nameToken.text}' expects ${paramType}, actual ${inferred.type}.`,
              });
            }
          });
        }
      }
    };

    return { Function: checkFunction, AnonymousFunction: checkFunction };
  },
};
