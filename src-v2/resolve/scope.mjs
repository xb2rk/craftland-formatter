/**
 * @fileoverview Name tables over extracted declarations.
 *
 * One flattening used by every consumer (queries now, lint in Phase 8):
 * document order, parent chains preserved through DeclRecord.parentName.
 */

/**
 * Flatten declaration records (pre-order, document order).
 * @param {readonly import("../symbols/extractor.mjs").DeclRecord[]} declarations
 * @returns {import("../symbols/extractor.mjs").DeclRecord[]}
 */
export function flattenDeclarations(declarations) {
  const flat = [];
  const visit = (decl) => {
    flat.push(decl);
    for (const child of decl.children) visit(child);
  };
  for (const decl of declarations) visit(decl);
  return flat;
}

/**
 * @param {readonly import("../symbols/extractor.mjs").DeclRecord[]} declarations
 * @returns {{ byName: Map<string, import("../symbols/extractor.mjs").DeclRecord[]>,
 *             flat: import("../symbols/extractor.mjs").DeclRecord[] }}
 */
export function buildNameTable(declarations) {
  const flat = flattenDeclarations(declarations);
  const byName = new Map();
  for (const decl of flat) {
    const list = byName.get(decl.name);
    if (list) list.push(decl);
    else byName.set(decl.name, [decl]);
  }
  return { byName, flat };
}
