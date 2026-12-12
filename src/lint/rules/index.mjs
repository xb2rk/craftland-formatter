/**
 * @fileoverview Registry of all built-in FC lint rules.
 */

import { noAssignmentInCondition } from "./no-assignment-in-condition.mjs";
import { noSelfCompare } from "./no-self-compare.mjs";
import { noSelfAssignment } from "./no-self-assignment.mjs";
import { noEmptyBlock } from "./no-empty-block.mjs";
import { noUnreachableCode } from "./no-unreachable-code.mjs";
import { noZeroStepForLoop } from "./no-zero-step-for-loop.mjs";
import { noUnusedImports } from "./no-unused-imports.mjs";
import { noDuplicateImports } from "./no-duplicate-imports.mjs";
import { duplicateDefinition } from "./duplicate-definition.mjs";
import { unresolvedIdentifier } from "./unresolved-identifier.mjs";
import { unknownType } from "./unknown-type.mjs";
import { missingReturn } from "./missing-return.mjs";
import { typeMismatch } from "./type-mismatch.mjs";
import { callArity } from "./call-arity.mjs";
import { inferredTypeMismatch } from "./inferred-type-mismatch.mjs";

/** @type {readonly import("../../types/lint.js").LintRule[]} */
export const BUILTIN_RULES = [
  noAssignmentInCondition,
  noSelfCompare,
  noSelfAssignment,
  noEmptyBlock,
  noUnreachableCode,
  noZeroStepForLoop,
  noUnusedImports,
  noDuplicateImports,
  // Semantic checker rules (compiler-parity tiers in registry metadata).
  duplicateDefinition,
  unresolvedIdentifier,
  unknownType,
  missingReturn,
  typeMismatch,
  inferredTypeMismatch,
  callArity,
];

/** @type {ReadonlyMap<string, import("../../types/lint.js").LintRule>} */
export const RULES_BY_ID = new Map(BUILTIN_RULES.map((rule) => [rule.id, rule]));
