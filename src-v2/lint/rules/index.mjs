/**
 * @fileoverview Registry of all built-in FC lint rules (JS-owned code
 * rules; Go project-check owns data/project checks in its own namespace).
 */

import { callArity } from "./call-arity.mjs";
import { duplicateDefinition } from "./duplicate-definition.mjs";
import { inferredTypeMismatch } from "./inferred-type-mismatch.mjs";
import { missingReturn } from "./missing-return.mjs";
import { noAssignmentInCondition } from "./no-assignment-in-condition.mjs";
import { noDuplicateImports } from "./no-duplicate-imports.mjs";
import { noEmptyBlock } from "./no-empty-block.mjs";
import { noSelfAssignment } from "./no-self-assignment.mjs";
import { noSelfCompare } from "./no-self-compare.mjs";
import { noUnreachableCode } from "./no-unreachable-code.mjs";
import { noUnusedImports } from "./no-unused-imports.mjs";
import { noZeroStepForLoop } from "./no-zero-step-for-loop.mjs";
import { typeMismatch } from "./type-mismatch.mjs";
import { unknownType } from "./unknown-type.mjs";
import { unresolvedIdentifier } from "./unresolved-identifier.mjs";

/** @type {readonly object[]} */
export const BUILTIN_RULES = [
  noAssignmentInCondition,
  noSelfCompare,
  noSelfAssignment,
  noEmptyBlock,
  noUnreachableCode,
  noZeroStepForLoop,
  noUnusedImports,
  noDuplicateImports,
  duplicateDefinition,
  unresolvedIdentifier,
  unknownType,
  missingReturn,
  typeMismatch,
  inferredTypeMismatch,
  callArity,
];

/** @type {ReadonlyMap<string, object>} */
export const RULES_BY_ID = new Map(BUILTIN_RULES.map((rule) => [rule.id, rule]));
