/**
 * @fileoverview Published formatter options: the single source from which
 * CLI flags, the JSON schema, VSCode settings and the reference page are
 * generated (see scripts/gen-config-artifacts.mjs).
 *
 * This module is pure data plus validation. It knows nothing about the
 * printer's internal style shape (that assembly belongs to the format
 * package) and nothing about file discovery or precedence (that IO lives
 * in the service layer). Option defaults are external contract: they are
 * pinned by parity tests against the v1 registry until the v2 cutover.
 *
 * @typedef {{
 *   path: string, type: "integer" | "boolean" | "enum",
 *   values?: readonly string[], minimum?: number, maximum?: number,
 *   default: number | boolean | string, cli: string,
 *   description: string, example: number | boolean | string
 * }} OptionDefinition
 */

/** @type {readonly OptionDefinition[]} */
export const OPTIONS = Object.freeze([
  { path: "printWidth", type: "integer", minimum: 1, default: 120, cli: "--print-width", description: "Target display columns for groups.", example: 100 },
  { path: "indent.style", type: "enum", values: ["space", "tab"], default: "space", cli: "--indent-style", description: "Indent with spaces or tabs.", example: "tab" },
  { path: "indent.size", type: "integer", minimum: 1, default: 2, cli: "--indent-size", description: "Spaces per indent level when indent.style is space.", example: 4 },
  { path: "indent.continuation", type: "integer", minimum: 0, maximum: 4, default: 1, cli: "--indent-continuation", description: "Extra indent levels for broken binary-expression tails.", example: 2 },
  { path: "alignment.collections", type: "boolean", default: true, cli: "--align-collections", description: "Align map colons and struct equals signs in broken collections.", example: false },
  { path: "alignment.enums", type: "boolean", default: true, cli: "--align-enums", description: "Align equals signs and trailing comments in enum declarations.", example: false },
  { path: "alignment.fields", type: "boolean", default: true, cli: "--align-fields", description: "Align names, types, and equals signs in tuple, component, and graph field declarations.", example: false },
  { path: "endOfLine", type: "enum", values: ["lf", "crlf", "preserve"], default: "preserve", cli: "--end-of-line", description: "Line ending for generated layout.", example: "crlf" },
  { path: "finalNewline", type: "boolean", default: true, cli: "--final-newline", description: "Append a final line ending when missing.", example: false },
  { path: "lineBreaks", type: "enum", values: ["canonical", "preserve"], default: "canonical", cli: "--line-breaks", description: "Reflow safe groups or retain existing breaks.", example: "preserve" },
  { path: "wrap.calls", type: "enum", values: ["preserve", "auto", "always", "never"], default: "preserve", cli: "--wrap-calls", description: "Wrapping of call arguments.", example: "auto" },
  { path: "wrap.parameters", type: "enum", values: ["preserve", "auto", "always", "never"], default: "preserve", cli: "--wrap-parameters", description: "Preserve parameter line-break positions or reflow function/event and function-type signatures.", example: "auto" },
  { path: "wrap.collections", type: "enum", values: ["preserve", "auto", "always", "never"], default: "auto", cli: "--wrap-collections", description: "Wrapping of collection entries.", example: "always" },
  { path: "wrap.conditions", type: "enum", values: ["auto", "always", "never"], default: "auto", cli: "--wrap-conditions", description: "Wrapping of logical chains in conditions, assignments, returns and group items.", example: "always" },
  { path: "spacing.operators", type: "enum", values: ["spaced", "compact"], default: "spaced", cli: "--spacing-operators", description: "Spaces around binary and compound operators; required lexical separators remain.", example: "compact" },
  { path: "spacing.assignment", type: "enum", values: ["inherit", "spaced", "compact"], default: "inherit", cli: "--spacing-assignment", description: "Spaces around = and :=; inherit follows spacing.operators.", example: "compact" },
  { path: "spacing.comma", type: "enum", values: ["spaced", "compact"], default: "spaced", cli: "--spacing-comma", description: "Space after commas in flat groups.", example: "compact" },
  { path: "spacing.brackets", type: "enum", values: ["tight", "spaced"], default: "tight", cli: "--spacing-brackets", description: "Padding inside flat collections.", example: "spaced" },
  { path: "imports.sort", type: "boolean", default: true, cli: "--sort-imports", description: "Sort complete imports with attached comments into standard, Contracts and project groups.", example: false },
  { path: "blankLines.maxConsecutive", type: "integer", minimum: 0, maximum: 2, default: 1, cli: "--blank-lines-max", description: "Maximum source blank lines kept between entries.", example: 0 },
  { path: "blankLines.afterImports", type: "enum", values: ["always", "preserve", "never"], default: "always", cli: "--blank-lines-after-imports", description: "Blank line after the last import.", example: "preserve" },
  { path: "blankLines.betweenMembers", type: "enum", values: ["preserve", "always", "never"], default: "preserve", cli: "--blank-lines-between-members", description: "Blank lines between graph or declaration members.", example: "always" },
  { path: "blankLines.betweenFunctions", type: "enum", values: ["always", "preserve", "never"], default: "preserve", cli: "--blank-lines-between-functions", description: "Enforce a blank line between function and event members in graphs.", example: "always" },
  { path: "syntax.canonicalHeaders", type: "enum", values: ["preserve", "canonical"], default: "preserve", cli: "--canonical-headers", description: "Keep or strip redundant parentheses around if/for/while condition headers.", example: "canonical" },
]);

const BY_PATH = new Map(OPTIONS.map((option) => [option.path, option]));
const NESTED_PARENTS = new Set(
  OPTIONS.filter((option) => option.path.includes(".")).map((option) => option.path.split(".")[0]),
);

/** Error raised for any invalid published configuration value. */
export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Fresh flat leaf map of defaults: dotted path -> default value.
 * Callers apply precedence per leaf, never mutate shared state.
 * @returns {Record<string, number | boolean | string>}
 */
export function defaultLeaves() {
  return Object.fromEntries(OPTIONS.map((option) => [option.path, option.default]));
}

/**
 * @param {unknown} value
 * @returns {boolean} True for plain non-array objects.
 */
export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validate one setting using the same contract as the generated schema.
 * @param {string} path Dotted option path.
 * @param {unknown} value
 * @param {string} location Human-readable origin for the error message.
 * @returns {number | boolean | string} The validated value.
 */
export function validateLeaf(path, value, location) {
  const option = BY_PATH.get(path);
  if (!option) {
    throw new ConfigError(`${location}: unknown option ${path}`);
  }
  if (option.type === "integer") {
    const valid = Number.isInteger(value) &&
      (option.minimum === undefined || value >= option.minimum) &&
      (option.maximum === undefined || value <= option.maximum);
    if (!valid) {
      const range = option.maximum === undefined
        ? `>= ${option.minimum}`
        : `between ${option.minimum} and ${option.maximum}`;
      throw new ConfigError(`${location}: ${path} must be an integer ${range}`);
    }
    return value;
  }
  if (option.type === "boolean") {
    if (typeof value !== "boolean") {
      throw new ConfigError(`${location}: ${path} must be true or false`);
    }
    return value;
  }
  if (!option.values.includes(value)) {
    throw new ConfigError(`${location}: ${path} must be one of ${option.values.join(", ")}`);
  }
  return value;
}

/**
 * Flatten a nested public config object into validated dotted leaves.
 * Unknown keys at either level are rejected.
 * @param {unknown} input
 * @param {string} location
 * @returns {Record<string, number | boolean | string>}
 */
export function optionLeaves(input, location) {
  if (!isObject(input)) {
    throw new ConfigError(`${location}: options must be an object`);
  }
  const leaves = {};
  for (const [key, value] of Object.entries(input)) {
    if (NESTED_PARENTS.has(key)) {
      if (!isObject(value)) {
        throw new ConfigError(`${location}: ${key} must be an object`);
      }
      for (const [nested, nestedValue] of Object.entries(value)) {
        const path = `${key}.${nested}`;
        leaves[path] = validateLeaf(path, nestedValue, location);
      }
      continue;
    }
    leaves[key] = validateLeaf(key, value, location);
  }
  return leaves;
}

/**
 * Rebuild the public nested shape from validated leaves.
 * @param {Readonly<Record<string, unknown>>} leaves
 * @returns {Record<string, unknown>}
 */
export function nestLeaves(leaves) {
  const result = {};
  for (const [path, value] of Object.entries(leaves)) {
    const [parent, child] = path.split(".");
    if (child) {
      result[parent] ??= {};
      result[parent][child] = value;
    } else {
      result[parent] = value;
    }
  }
  return result;
}
