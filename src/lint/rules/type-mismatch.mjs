/**
 * @fileoverview Checker rule: type-mismatch (Tier A, literal scope)
 *
 * Flags LITERAL assignments whose literal kind cannot match the
 * declared scalar type — the exact subset the differential probe
 * (scripts/probe-lint-vs-compiler.mjs) proved the compiler rejects
 * with Error_AssignmentTypeNotMatch:
 *   - `var x int = "hello"` declarations
 *   - assignments of literals to uniquely-declared scalar variables
 *     (parameters and explicitly/inferred-typed vars)
 *   - member assignments `d.Count = "hello"` against tuple/component
 *     field types from imported contracts
 *   - index assignments `xs[0] = "hello"` against List<T>/Map<K,V>
 *     element types
 *   - literal call arguments against resolved parameter types
 *     (the engine `Number` pseudo-type accepts int/float)
 *
 * Non-literal values are deliberately NOT judged here: they belong
 * to inferred-type-mismatch (Tier B), whose expression inference is
 * necessarily approximate over token spans. Keeping this rule to
 * literals is what makes Tier A error severity safe: on the PVZ
 * tree it produces zero findings.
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
  syntaxTokens,
  tokensInRange,
} from "../scope.mjs";

/** @type {import("../../types/lint.js").LintRule} */
export const typeMismatch = {
  id: "type-mismatch",
  description: "Disallow literal assignments incompatible with the declared scalar type (compiler Error_AssignmentTypeNotMatch parity).",
  defaultSeverity: "error",
  meta: { category: "correctness", tier: "A", officialOverlap: "possible" },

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

        for (let i = 0; i < bodyTokens.length; i++) {
          const tok = bodyTokens[i];
          const globalIdx = tokens.indexOf(tok);

          // var <name> <Type> = <literal>
          if (tok.text === "var" && tokens[globalIdx + 3]?.text === "=") {
            const type = tokens[globalIdx + 2]?.text;
            if (type) reportLiteral(tokens[globalIdx + 1], type, globalIdx + 4);
            continue;
          }
          // <name> = <literal> at a statement boundary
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
          // <name>([...]|.<field>)* = <literal>: resolve the full LHS
          // chain to its final type (nested lists/maps, member after
          // index, ...). A chain TERMINATING in a Map index stays
          // silent: that verdict flipped across editorGen states
          // (dropped probe, 2026-12-12); terminating in a List element
          // or a member field is compiler-rejected in every probed
          // shape, including through a Map intermediate.
          if (tok.kind === "IDENTIFIER") {
            const isChainStart = tokens[globalIdx + 1]?.text === "[" ||
              (tokens[globalIdx + 1]?.text === "." && tokens[globalIdx + 2]?.kind === "IDENTIFIER" && tokens[globalIdx + 3]?.text !== "(");
            if (isChainStart) {
              const resolved = resolveTargetChain(tokens, globalIdx + 1, declared.get(tok.text) ?? null, scope.memberTypes);
              if (resolved && tokens[resolved.nextIdx]?.text === "=" && resolved.lastKind !== "mapIndex") {
                reportLiteral(resolved.lastFieldToken ?? tok, resolved.type, resolved.nextIdx + 1);
              }
              continue;
            }
          }
          // <call(...)>([...]|.<field>)* = <literal>: call return type,
          // then the same chain resolution as above.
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
                if (resolved && tokens[resolved.nextIdx]?.text === "=" && resolved.lastKind !== "mapIndex") {
                  reportLiteral(resolved.lastFieldToken ?? nameToken, resolved.type, resolved.nextIdx + 1);
                }
              }
            }
          }
          // Literal call arguments vs resolved parameter types.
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
            // Walk arguments at top level, checking literal kinds.
            let depth = 0;
            let argPos = 0;
            let expectValue = true;
            for (let j = openIdx; j < tokens.length; j++) {
              const t = tokens[j];
              if (t.text === "(" || t.text === "[" || t.text === "{") { depth++; continue; }
              if (t.text === ")" || t.text === "]" || t.text === "}") {
                depth--;
                if (depth === 0) break;
                continue;
              }
              if (depth !== 1) continue;
              if (t.text === ",") { argPos++; expectValue = true; continue; }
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
      },
    };
  },
};
