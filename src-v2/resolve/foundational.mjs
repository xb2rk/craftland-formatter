/**
 * @fileoverview Foundational type names shared by resolve and lint.
 *
 * The large generated list (from StdLibrary.fcc, pinned data like the
 * lexicon — regenerate with scripts/gen-foundational-types.mjs after
 * Studio updates) is re-exported from `foundational.generated.mjs`.
 * Scalar/builtin spellings live here directly. Unknown-type verdicts use
 * exactly this set so headless and Studio runs agree.
 */

export { FOUNDATIONAL_TYPE_NAMES } from "./foundational.generated.mjs";
import { FOUNDATIONAL_TYPE_NAMES } from "./foundational.generated.mjs";

/** Built-in scalar and structural type spellings (GRAMMAR §9.1). */
export const SCALAR_TYPE_NAMES = new Set([
  "object", "bool", "int", "int64", "float", "string",
  "Vector2", "Vector3", "Quaternion", "LocString", "Type", "Color",
]);

/** Generic container heads whose arguments are checked recursively. */
export const GENERIC_TYPE_HEADS = new Set(["List", "Map", "entity"]);

/**
 * @param {string} name
 * @returns {boolean} True when the name is a known built-in/foundational type.
 */
export function isFoundationalType(name) {
  return SCALAR_TYPE_NAMES.has(name) || GENERIC_TYPE_HEADS.has(name) ||
    FOUNDATIONAL_TYPE_NAMES.has(name);
}
