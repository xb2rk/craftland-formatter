/**
 * @fileoverview Checker rule: inferred-type-mismatch (Tier B)
 *
 * Typed-expression counterpart of type-mismatch: where the Tier A
 * rule judges only literal values, this rule evaluates non-literal
 * expressions (identifiers, member access, calls, binary ops) with
 * inferExprType and compares the inferred type against the declared
 * variable/field/element/parameter type. The compiler rejects the
 * proven mismatches in this class (AssignmentTypeNotMatch family,
 * differential-probe-verified 2026-12-12), but token-span inference
 * cannot see every FC idiom (partial graphs, coercions), so this
 * rule stays warn-only until whole-tree precision is proven.
 *
 * Deliberately silent on: index READS (compiler accepts mismatched
 * reads — probe-verified), return statements (compiler accepts any
 * returned type — probe-verified), comparisons, and any expression
 * whose type cannot be inferred confidently.
 */

import {
  baseTypeName,
  callArgTokenRanges,
  collectFunctionDeclared,
  collectMemberTypesFromTree,
  exprEndIndex,
  importedScope,
  inferExprType,
  literalCompatible,
  literalKindAt,
  ownFlatSymbols,
  ownSymbols,
  signatureParamType,
  splitTopLevelParamsString,
  syntaxTokens,
  tokensInRange,
} from "../scope.mjs";

const SCALAR_TYPES = new Set(["int", "int64", "float", "string", "bool", "LocString"]);

/**
 * @param {string} expected
 * @param {string | null} actual
 */
function typesCompatible(expected, actual) {
  if (!actual) return true;
  if (expected === "Number") return actual === "int" || actual === "float" || actual === "Number";
  if (!SCALAR_TYPES.has(expected)) return true;
  const kindOf = (t) => (t === "int" || t === "int64" ? "int" : t === "float" ? "float" : t === "string" || t === "LocString" ? "string" : t === "bool" ? "bool" : null);
  const expectedKind = kindOf(expected);
  const actualKind = kindOf(actual);
  if (!expectedKind || !actualKind) return true;
  return literalCompatible(expectedKind, actualKind);
}

/** @type {import("../../types/lint.js").LintRule} */
export const inferredTypeMismatch = {
  id: "inferred-type-mismatch",
  description: "Disallow assignments/call arguments whose inferred expression type mismatches the declared type (warn-tier typed inference).",
  defaultSeverity: "warn",
  meta: { category: "correctness", tier: "B", officialOverlap: "possible" },

  create(context) {
    const tokens = syntaxTokens(context);
    let cachedScope = null;
    const getScope = () => {
      if (cachedScope) return cachedScope;
      const scope = importedScope(context);
      collectMemberTypesFromTree(ownSymbols(context), scope.memberTypes);
      cachedScope = scope;
      return scope;
    };

    return {
      Function(node) {
        const body = (node.children ?? []).find((c) => c.kind === "CodeBlock");
        if (!body) return;
        const scope = getScope();
        // NOTE: unresolved imports do NOT disable this rule — the local
        // declared-type map still proves local mismatches, and calls
        // whose signatures cannot be resolved simply yield no opinion.
        // (Fully silent would hide exactly the local cases CI can prove.)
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
        const checkExpr = (expectedType, valueStart, valueEnd, reportToken, contextMsg) => {
          // Literal-only values belong to the Tier A rule.
          if (literalKindAt(tokens, valueStart) && valueStart + 1 >= valueEnd) return;
          if (literalKindAt(tokens, valueStart) && tokens[valueStart]?.text !== "-" && tokens[valueStart + 1] && valueStart + 1 >= valueEnd) return;
          const inferred = inferExprType(tokens, valueStart, valueEnd, env);
          // String-typed targets coerce numeric operands (concat chains
          // like `cycle + "|" + reroll` assigned to string are legal and
          // common) — binary issues inside them are not mismatches.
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
          void contextMsg;
        };

        for (let i = 0; i < bodyTokens.length; i++) {
          const tok = bodyTokens[i];
          const globalIdx = tokens.indexOf(tok);

          // var <name> = <typed expr> (inferred declaration: only
          // internal binary mismatches are judged, no expected type)
          if (tok.text === "var" && tokens[globalIdx + 2]?.text === "=") {
            checkExpr(null, globalIdx + 3, exprEndIndex(tokens, globalIdx + 3), tok);
            continue;
          }
          // var <name> <Type> = <typed expr>
          if (tok.text === "var" && tokens[globalIdx + 3]?.text === "=") {
            const type = tokens[globalIdx + 2]?.text;
            if (type) checkExpr(type, globalIdx + 4, exprEndIndex(tokens, globalIdx + 4), tokens[globalIdx + 1]);
            continue;
          }
          // <name> = <typed expr>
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
          // <name>[...].<field> = <typed expr>: element type, then field type.
          if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "[") {
            let depth = 0;
            let closeIdx = -1;
            for (let j = globalIdx + 1; j < tokens.length; j++) {
              if (tokens[j].text === "[") depth++;
              else if (tokens[j].text === "]") {
                depth--;
                if (depth === 0) { closeIdx = j; break; }
              }
            }
            if (closeIdx > 0 && tokens[closeIdx + 1]?.text === "." &&
                tokens[closeIdx + 2]?.kind === "IDENTIFIER" && tokens[closeIdx + 3]?.text === "=") {
              const declaredType = declared.get(tok.text) ?? "";
              const lm = /^List\s*<([\s\S]*)>$/.exec(declaredType.trim());
              const elemType = lm ? splitTopLevelParamsString(lm[1])?.[0]?.trim() : null;
              const fieldType = elemType
                ? scope.memberTypes.get(baseTypeName(elemType))?.get(tokens[closeIdx + 2].text)
                : undefined;
              if (fieldType) {
                checkExpr(fieldType, closeIdx + 4, exprEndIndex(tokens, closeIdx + 4), tokens[closeIdx + 2]);
              }
            }
            continue;
          }
          // <call(...)>.<field> = <typed expr>: call return type, then field type.
          {
            const qualifiedCall = tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "." &&
              tokens[globalIdx + 2]?.kind === "IDENTIFIER" && tokens[globalIdx + 3]?.text === "(";
            const bareCallStart = tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "(" &&
              !(i > 0 && bodyTokens[i - 1].text === ".");
            if (qualifiedCall || bareCallStart) {
              const nameToken = qualifiedCall ? tokens[globalIdx + 2] : tok;
              const openIdx = qualifiedCall ? globalIdx + 3 : globalIdx + 1;
              let depth = 0;
              let closeIdx = -1;
              for (let j = openIdx; j < tokens.length; j++) {
                if (tokens[j].text === "(") depth++;
                else if (tokens[j].text === ")") {
                  depth--;
                  if (depth === 0) { closeIdx = j; break; }
                }
              }
              if (closeIdx > 0 && tokens[closeIdx + 1]?.text === "." &&
                  tokens[closeIdx + 2]?.kind === "IDENTIFIER" && tokens[closeIdx + 3]?.text === "=") {
                const signatureObj = qualifiedCall
                  ? scope.signatures.get(`${tok.text}.${nameToken.text}`)
                  : signaturesBare.get(tok.text);
                const base = signatureObj?.returnType ? baseTypeName(signatureObj.returnType) : null;
                const fieldType = base ? scope.memberTypes.get(base)?.get(tokens[closeIdx + 2].text) : undefined;
                if (fieldType) {
                  checkExpr(fieldType, closeIdx + 4, exprEndIndex(tokens, closeIdx + 4), tokens[closeIdx + 2]);
                }
              }
            }
          }
          // <name>.<field> = <typed expr>
          if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "." &&
              tokens[globalIdx + 2]?.kind === "IDENTIFIER" && tokens[globalIdx + 3]?.text === "=") {
            const baseType = declared.get(tok.text);
            const base = baseType ? baseTypeName(baseType) : null;
            const fieldType = base ? scope.memberTypes.get(base)?.get(tokens[globalIdx + 2].text) : undefined;
            if (fieldType) {
              checkExpr(fieldType, globalIdx + 4, exprEndIndex(tokens, globalIdx + 4), tokens[globalIdx + 2]);
            }
            continue;
          }
          // <name>[...] = <typed expr> against List<T>/Map<K,V> element types.
          // (Index READS are deliberately not checked: the compiler accepts
          // mismatched reads — probe-verified 2026-12-12.)
          if (tok.kind === "IDENTIFIER" && tokens[globalIdx + 1]?.text === "[") {
            const declaredType = declared.get(tok.text) ?? "";
            const m = /^List\s*<([\s\S]*)>$/.exec(declaredType.trim());
            if (m) {
              let depth = 0;
              let closeIdx = -1;
              for (let j = globalIdx + 1; j < tokens.length; j++) {
                if (tokens[j].text === "[") depth++;
                else if (tokens[j].text === "]") {
                  depth--;
                  if (depth === 0) { closeIdx = j; break; }
                }
              }
              if (closeIdx > 0 && tokens[closeIdx + 1]?.text === "=") {
                const parts = splitTopLevelParamsString(m[1]);
                const elemType = parts?.[0]?.trim(); // List only: Map index assignment is compiler-lenient (probe 2026-12-12)
                if (elemType) {
                  checkExpr(elemType, closeIdx + 2, exprEndIndex(tokens, closeIdx + 2), tok);
                }
              }
            }
            continue;
          }
          // Call arguments with typed (non-literal) expressions.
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
              if (literalKindAt(tokens, range.start) && range.start + 1 >= range.end) return; // Tier A owns literals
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
      },
    };
  },
};
