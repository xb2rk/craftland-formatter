/**
 * @fileoverview Recursive-descent FC parser (GRAMMAR §3–§11).
 *
 * One method per grammar family: file/forms, declarations, graph body,
 * signatures (incl. OB56 default parameters), statements (incl. switch),
 * types and expressions. Expressions are scanned as token sequences with
 * nested delimited groups as child nodes and validated for operator
 * sequencing; precedence resolution for printing is re-derived from the
 * token spans by the format package, never from printed text.
 *
 * Strict mode (CLI): the first diagnostic aborts and no tree is returned,
 * so incomplete input can never be formatted. Tolerant mode (editor):
 * recovery synchronises to the next line/clause boundary and returns a
 * partial tree with diagnostics, which completion/indexer queries use.
 */

import { KEYWORDS } from "../lex/lexicon.generated.mjs";
import { createSourceText } from "../core/source.mjs";
import { NodeKind, createNode } from "./ast.mjs";
import { PARSE_DIAGNOSTIC_CODES as C } from "./diagnostics.mjs";
import { TokenStream, createTokenStream } from "./token-stream.mjs";

const N = NodeKind;
const kindOfSpelling = (spelling) => KEYWORDS[spelling];

const TYPE_SPELLINGS = [
  "object", "bool", "int", "int64", "float", "string", "Vector2", "Vector3",
  "Quaternion", "LocString", "struct", "export", "entity", "List", "Map", "Type", "Color",
];
const TYPE_KINDS = new Set(["IDENTIFIER", ...TYPE_SPELLINGS.map(kindOfSpelling).filter(Boolean)]);
const TYPE_KEYWORD_KINDS = new Set(TYPE_SPELLINGS.map(kindOfSpelling).filter(Boolean));
const GENERAL_IDENT_KINDS = new Set(
  ["IDENTIFIER", "element", "from", "Type", "Color", "List", "Map", "entity"]
    .map((spelling) => (spelling === "IDENTIFIER" ? "IDENTIFIER" : kindOfSpelling(spelling)))
    .filter(Boolean),
);

const BINARY_OPS = new Set([
  "||", "&&", "==", "!=", "<", "<=", ">", ">=", "|", "^", "&",
  "+", "-", "*", "/", "%", "as", "in",
]);
const ASSIGN_OPS = new Set([
  "=", ":=", "+=", "-=", "*=", "/=", "%=", "&=", "^=", "|=", ">>=", "<<=",
]);
const PREFIX_OPS = new Set(["!", "~", "-", "+"]);
const VECTOR_HEADS = new Set(["Vector2", "Vector3", "Quaternion"]);
const GENERIC_TYPE_HEADS = new Set(["List", "Map", "entity"]);
/** Exact type-argument counts for generic heads (GRAMMAR §9.2, oracle-pinned). */
const TYPE_ARGUMENT_COUNTS = new Map([["List", 1], ["Map", 2], ["entity", 1]]);
/** Decorator heads that are bare names: `[readonly]`, `[bridging]`, `[custom]` (GRAMMAR §4.1). */
const SINGLE_NAME_DECORATOR_KINDS = new Set(["IDENTIFIER", "READONLY", "BRIDGING"]);
const STATEMENT_KEYWORDS = new Set([
  "for", "if", "while", "switch", "var", "return", "break", "continue",
]);
/** Tokens that may never open a statement (oracle-pinned, GRAMMAR §7). */
const INVALID_STATEMENT_STARTS = new Set([
  "+", "-", "*", "/", "%", "&&", "||", "==", "!=", ".", ",", ":", "=", "<", ">", "[",
]);
/** Tokens that may not lead a line inside a delimited group (oracle-pinned). */
const LEADING_CONTINUATION_TOKENS = new Set([",", ".", "&&", "||", "+", "-", "*", "/"]);
const AFTER_TYPE_ARGUMENTS = new Set([
  "{", ".", "(", "[", ")", "]", "}", ":", ";", "=", ":=", ",",
  "==", "!=", "<", "<=", ">", ">=", "||", "&&", "+", "-", "*", "/", "%",
  "&", "|", "^", "as", "in", "++", "--",
]);
const AFTER_COMPOSITE = new Set([
  ".", "==", "!=", "<", "<=", ">", ">=", "||", "&&", "+", "-", "*", "/", "%",
  "&", "|", "^", "as", "in", ",", "]", ")", ":", "++", "--",
]);

class ParseAbort extends Error {}

/**
 * Parse one FC source file.
 * @param {string} source
 * @param {"fcg" | "fcc"} [kind]
 * @param {{
 *   tolerant?: boolean,
 *   lexed?: { tokens: readonly import("../lex/tokens.mjs").Token[],
 *             diagnostics: readonly import("../lex/tokens.mjs").LexDiagnostic[] }
 * }} [options] Pass `lexed` to reuse an existing lexing of the same source
 *   (the formatter does this to avoid lexing twice per pass).
 * @returns {{ tree: import("./ast.mjs").SyntaxNode | null, diagnostics: object[] }}
 */
export function parseSource(source, kind = "fcg", options = {}) {
  if (typeof source !== "string") throw new TypeError("FC source must be a string");
  if (kind !== "fcg" && kind !== "fcc") throw new TypeError("kind must be fcg or fcc");
  const parser = new Parser(source, kind, options?.tolerant === true, options?.lexed);
  return parser.parse();
}

/**
 * Tolerant entry point for editor queries (completion/indexer).
 * @param {string} source
 * @param {"fcg" | "fcc"} [kind]
 * @returns {{ tree: import("./ast.mjs").SyntaxNode | null, diagnostics: object[] }}
 */
export function parseTolerantSource(source, kind = "fcg") {
  return parseSource(source, kind, { tolerant: true });
}

class Parser {
  /**
   * @param {string} source @param {"fcg" | "fcc"} kind @param {boolean} tolerant
   * @param {{ tokens: readonly import("../lex/tokens.mjs").Token[],
   *           diagnostics: readonly import("../lex/tokens.mjs").LexDiagnostic[] }} [lexed]
   */
  constructor(source, kind, tolerant, lexed) {
    this.source = source;
    this.kind = kind;
    this.tolerant = tolerant;
    this.sourceText = createSourceText(source);
    const { stream, lexDiagnostics } = lexed
      ? { stream: new TokenStream(source, lexed.tokens), lexDiagnostics: lexed.diagnostics }
      : createTokenStream(source);
    this.stream = stream;
    /** @type {object[]} */
    this.lexDiagnostics = lexDiagnostics;
    /** @type {object[]} */
    this.diagnostics = [];
    this.lastAbortLine = 1;
    this.seenImport = false;
  }

  /** @returns {{ tree: object | null, diagnostics: object[] }} */
  parse() {
    try {
      const tree = this.parseFile();
      return { tree, diagnostics: [...this.lexDiagnostics, ...this.diagnostics] };
    } catch (error) {
      if (error instanceof ParseAbort && !this.tolerant) {
        return { tree: null, diagnostics: [...this.lexDiagnostics, ...this.diagnostics] };
      }
      if (error instanceof ParseAbort) {
        // Tolerant recovery at the top level failed structurally (EOF in a
        // block); surface an empty file rather than throwing to the host.
        const tree = createNode(N.File, 0, this.source.length, []);
        return { tree, diagnostics: [...this.lexDiagnostics, ...this.diagnostics] };
      }
      throw error;
    }
  }

  // ---- diagnostics -----------------------------------------------------

  /**
   * Record a diagnostic at a token (or the cursor) and abort this construct.
   * @param {string} code @param {string} message
   * @param {{ start: number, end: number } | null} [at]
   */
  fail(code, message, at = null) {
    const anchor = at ?? this.stream.current() ?? this.stream.previous();
    const start = anchor ? anchor.start : this.source.length;
    const end = anchor ? anchor.end : start;
    const { line, column } = this.sourceText.offsetToLineCol(start);
    this.lastAbortLine = line;
    // Diagnostic columns are 0-based throughout the tool (lexer tokens,
    // lint reports); SourceText columns are 1-based for editor positions.
    this.diagnostics.push({ phase: "parse", code, message, start, end, line, column: column - 1 });
    throw new ParseAbort(message);
  }

  /** Tolerant recovery: skip to the first token on a later line. */
  recoverToNextLine() {
    const before = this.stream.index;
    while (!this.stream.done()) {
      const token = this.stream.current();
      if (token.line > this.lastAbortLine) break;
      if (token.text === "}" || token.text === "case" || token.text === "default") break;
      this.stream.take();
    }
    if (this.stream.index === before && !this.stream.done()) this.stream.take();
  }

  // ---- token helpers ---------------------------------------------------

  /** @returns {import("../lex/tokens.mjs").Token | null} */
  current() { return this.stream.current(); }
  /** @param {number} [ahead] @returns {import("../lex/tokens.mjs").Token | null} */
  peek(ahead = 1) { return this.stream.peek(ahead); }
  /** @param {string} text @returns {boolean} */
  at(text) { return this.stream.at(text); }
  /** @returns {boolean} */
  done() { return this.stream.done(); }
  /** @returns {import("../lex/tokens.mjs").Token | null} */
  take() { return this.stream.take(); }
  /** @returns {import("../lex/tokens.mjs").Token | null} */
  previous() { return this.stream.previous(); }

  /**
   * @param {string} text @param {string} message
   * @returns {import("../lex/tokens.mjs").Token}
   */
  expectText(text, message) {
    const token = this.current();
    if (!token || token.text !== text) this.fail(C.ExpectedToken, message, token);
    return this.take();
  }

  /** @param {import("../lex/tokens.mjs").Token | null} token */
  isNameToken(token) {
    return token !== null && GENERAL_IDENT_KINDS.has(token.kind);
  }

  /**
   * @param {string} code @param {string} message
   * @returns {import("../lex/tokens.mjs").Token}
   */
  expectName(code, message) {
    const token = this.current();
    if (!this.isNameToken(token)) this.fail(code, message, token);
    return this.take();
  }

  /** Consume `ident (.ident)*`; returns the last name token. */
  expectDottedName(code, message) {
    let last = this.expectName(code, message);
    while (this.at(".") && this.isNameToken(this.peek(1))) {
      this.take();
      last = this.expectName(code, message);
    }
    return last;
  }

  /** @param {import("../lex/tokens.mjs").Token | null} token */
  startsType(token) {
    return token != null && (TYPE_KINDS.has(token.kind) || token.text === "func");
  }

  isAnonymousFunctionStart() {
    if (this.at("async") && this.peek(1)?.text === "func") {
      return this.peek(2)?.text === "(";
    }
    return this.at("func") && this.peek(1)?.text === "(";
  }

  /**
   * True when a `func(...)`/`async func(...)` starting here is an anonymous function literal
   * (has a `{` body). If no body follows the signature, it's a function TYPE.
   */
  anonymousFunctionHasBody() {
    const tokens = this.stream.tokens;
    let i = this.stream.index;
    if (tokens[i]?.text === "async") i += 1;
    if (tokens[i]?.text !== "func") return false;
    i += 1;
    if (tokens[i]?.text !== "(") return false;
    // scan to matching ')'
    let depth = 0;
    let sawOpen = false;
    for (; i < tokens.length; i += 1) {
      const t = tokens[i].text;
      if (t === "(") { depth += 1; sawOpen = true; }
      else if (t === ")") {
        depth -= 1;
        if (sawOpen && depth === 0) { i += 1; break; }
      }
    }
    // optional return type: if next starts a type and is not '{', skip one type
    if (i < tokens.length && tokens[i].text !== "{" && this.startsType(tokens[i])) {
      i = this.skipTypeTokens(tokens, i);
    }
    return tokens[i]?.text === "{";
  }

  /** Skip over a type token sequence starting at i (best-effort, conservative). */
  skipTypeTokens(tokens, i) {
    if (i >= tokens.length) return i;
    const t = tokens[i];
    if (t.text === "func" || (t.text === "async" && tokens[i + 1]?.text === "func")) {
      if (tokens[i].text === "async") i += 1; // async
      i += 1; // func
      // skip signature
      let depth = 0; let sawOpen = false;
      for (; i < tokens.length; i += 1) {
        const x = tokens[i].text;
        if (x === "(") { depth += 1; sawOpen = true; }
        else if (x === ")") { depth -= 1; if (sawOpen && depth === 0) { i += 1; break; } }
      }
      // optional return type
      if (i < tokens.length && tokens[i].text !== "{" && tokens[i].text !== "," && tokens[i].text !== ")" && tokens[i].text !== ">" && this.startsType(tokens[i])) {
        i = this.skipTypeTokens(tokens, i);
      }
      return i;
    }
    // name / dotted name
    if (!this.isNameToken(t) && !TYPE_KINDS.has(t.kind)) return i;
    i += 1;
    while (i + 1 < tokens.length && tokens[i].text === "." && this.isNameToken(tokens[i + 1])) i += 2;
    // generic args
    if (i < tokens.length && tokens[i].text === "<") {
      let depth = 0;
      for (; i < tokens.length; i += 1) {
        if (tokens[i].text === "<") depth += 1;
        else if (tokens[i].text === ">") { depth -= 1; if (depth === 0) { i += 1; break; } }
      }
    }
    return i;
  }

  // ---- file level (GRAMMAR §3) -----------------------------------------

  parseFile() {
    const items = [];
    while (!this.done()) {
      if (this.at("}")) {
        if (!this.tolerant) this.fail(C.UnexpectedClosingDelimiter, "Unexpected '}'.");
        this.take();
        continue;
      }
      try {
        const item = this.parseTopLevelItem();
        if (item) items.push(item);
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    return createNode(N.File, 0, this.source.length, items);
  }

  parseTopLevelItem() {
    const decorators = this.parseDecorators();
    // Declaration modifiers that carry no body of their own.
    while (this.at("abstract") || this.at("partial") || this.at("export")) this.take();
    const head = this.current();
    if (!head) {
      if (decorators.length) this.fail(C.MisplacedDecorator, "Decorator must precede a declaration.", decorators[0]);
      return null;
    }
    switch (head.text) {
      case "import":
        if (decorators.length) this.fail(C.MisplacedDecorator, "Decorators cannot precede an import.", decorators[0]);
        return this.parseImport();
      case "graph":
      case "static":
        return this.parseGraphDecl(decorators);
      case "declare":
        return this.parseDeclareGraph(decorators);
      case "define":
        return this.parseDefine(decorators);
      case "alias":
        return this.parseAlias(decorators);
      case "enum":
        return this.parseEnum(decorators);
      case "tuple":
        return this.parseTupleOrComponent(decorators, N.Tuple);
      case "component":
        return this.parseTupleOrComponent(decorators, N.Component);
      case "func":
      case "async":
        return this.parseFunction(decorators, {});
      case "event":
        return this.parseEvent(decorators, {});
      default:
        return this.fail(C.UnexpectedTopLevel, `Unexpected token '${head.text}' at the top level.`, head);
    }
  }

  /** @returns {import("./ast.mjs").SyntaxNode[]} */
  parseDecorators() {
    const decorators = [];
    while (this.at("[")) decorators.push(this.parseDecorator());
    return decorators;
  }

  parseDecorator() {
    const open = this.take();
    const interiorStart = this.stream.index;
    let depth = 1;
    while (!this.done()) {
      const token = this.current();
      if (token.text === "[") depth += 1;
      else if (token.text === "]") {
        depth -= 1;
        if (depth === 0) {
          const close = this.take();
          const interior = this.stream.tokens.slice(interiorStart, this.stream.index - 1);
          this.validateDecoratorShape(interior, open);
          return createNode(N.Decorator, open.start, close.end, []);
        }
      }
      this.take();
    }
    return this.fail(C.UnterminatedDelimited, "Unterminated decorator.", open);
  }

  /**
   * Decorator argument shapes (GRAMMAR §4.1, oracle-pinned): bare-name
   * decorators take no arguments; `[accept …]`/`[combine …]` take a
   * comma-separated type list; `[element …]` takes exactly one type.
   * @param {readonly import("../lex/tokens.mjs").Token[]} tokens Interior tokens.
   * @param {import("../lex/tokens.mjs").Token} open
   */
  validateDecoratorShape(tokens, open) {
    const head = tokens[0];
    if (!head) this.fail(C.InvalidDecorator, "Decorator requires a name.", open);
    if (SINGLE_NAME_DECORATOR_KINDS.has(head.kind)) {
      if (tokens.length !== 1) {
        this.fail(C.InvalidDecorator, "This decorator takes no arguments.", tokens[1]);
      }
      return;
    }
    if (head.kind === "ACCEPT" || head.kind === "ELEMENT" || head.kind === "COMBINE") {
      let index = this.readTypeTokens(tokens, 1);
      while (head.kind !== "ELEMENT" && tokens[index]?.text === ",") {
        index = this.readTypeTokens(tokens, index + 1);
      }
      if (index !== tokens.length) {
        this.fail(C.InvalidDecorator, "Unexpected decorator argument.", tokens[index]);
      }
      return;
    }
    this.fail(C.InvalidDecorator, "Expected a decorator name.", head);
  }

  /**
   * Consume one type over a token array (decorator arguments); returns the
   * index just past it. Generic arity follows TYPE_ARGUMENT_COUNTS.
   * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
   * @param {number} index
   * @returns {number}
   */
  readTypeTokens(tokens, index) {
    const first = tokens[index];
    if (!this.startsType(first)) {
      this.fail(C.ExpectedIdentifier, "Expected a type in a decorator argument.", first ?? tokens.at(-1) ?? null);
    }
    let name = first.text;
    index += 1;
    while (tokens[index]?.text === "." && this.startsType(tokens[index + 1]) && tokens[index + 1].text !== "func") {
      name = tokens[index + 1].text;
      index += 2;
    }
    if (name === "func") {
      if (tokens[index]?.text !== "(") {
        this.fail(C.ExpectedToken, "Function types require a parameter list.", tokens[index] ?? first);
      }
      let depth = 0;
      while (index < tokens.length) {
        const text = tokens[index].text;
        index += 1;
        if (text === "(" || text === "[" || text === "{") depth += 1;
        else if (text === ")" || text === "]" || text === "}") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (this.startsType(tokens[index])) index = this.readTypeTokens(tokens, index);
      return index;
    }
    const expected = TYPE_ARGUMENT_COUNTS.get(name);
    if (expected !== undefined) {
      if (tokens[index]?.text !== "<") {
        if (name === "entity") return index;
        this.fail(C.InvalidTypeArguments, `'${name}' requires type arguments.`, tokens[index] ?? first);
      }
      index += 1;
      if (tokens[index]?.text === ">") {
        this.fail(C.InvalidTypeArguments, `'${name}' requires ${expected} type argument(s).`, tokens[index]);
      }
      let count = 0;
      for (;;) {
        index = this.readTypeTokens(tokens, index);
        count += 1;
        if (tokens[index]?.text === ",") { index += 1; continue; }
        break;
      }
      if (tokens[index]?.text !== ">") {
        this.fail(C.InvalidTypeArguments, `Expected '>' to close '${name}' type arguments.`, tokens[index] ?? first);
      }
      const close = tokens[index];
      index += 1;
      if (count !== expected) {
        this.fail(C.InvalidTypeArguments, `'${name}' requires exactly ${expected} type argument(s) but got ${count}.`, close);
      }
      return index;
    }
    if (tokens[index]?.text === "<") {
      this.fail(C.InvalidTypeArguments, `Type arguments are not allowed on '${name}'; only List, Map and entity are generic.`, tokens[index]);
    }
    return index;
  }

  /**
   * Placement: a decorator head kind is only allowed on the declaration
   * families its GRAMMAR §4.1 wrapper targets (oracle parity matrix).
   * @param {import("./ast.mjs").SyntaxNode[]} decorators
   * @param {readonly string[]} allowed Decorator head token kinds.
   */
  validateDecoratorPlacement(decorators, allowed) {
    for (const decorator of decorators) {
      const head = this.stream.tokens.find(
        (token) => token.start >= decorator.start && token.end <= decorator.end && token.text !== "[",
      );
      if (!head || !allowed.includes(head.kind)) {
        this.fail(C.MisplacedDecorator, "Decorator is not allowed on this declaration.", head ?? decorator);
      }
    }
  }

  parseImport() {
    const start = this.take(); // import
    let end;
    const first = this.current();
    if (first && (first.kind === "INTERPRETED_STRING_LIT" || first.kind === "RAW_STRING_LIT")) {
      this.take();
      if (!this.at("as")) this.fail(C.ExpectedImportAlias, "Library imports require an alias: import \"X.fcc\" as Alias.");
      this.take();
      end = this.expectName(C.ExpectedImportAlias, "Expected an import alias.").end;
    } else if (this.isNameToken(first)) {
      this.take();
      if (this.at("as")) {
        this.take();
        this.expectName(C.ExpectedImportAlias, "Expected an import alias after 'as'.");
      }
      if (!this.at("from")) this.fail(C.ExpectedImportFrom, "Expected 'from' in a script import.");
      this.take();
      const path = this.current();
      if (!path || (path.kind !== "INTERPRETED_STRING_LIT" && path.kind !== "RAW_STRING_LIT")) {
        this.fail(C.ExpectedImportTarget, "Expected a string path in the import.");
      }
      end = this.take().end;
    } else {
      this.fail(C.ExpectedImportTarget, "Expected a string path or a name after 'import'.", first);
    }
    this.seenImport = true;
    // Real-world corpus compatibility: tolerate optional trailing semicolon on imports.
    if (this.at(";")) { this.take(); end = this.previous().end; }
    return createNode(N.Import, start.start, end, []);
  }

  // ---- graph declarations (GRAMMAR §4.9, §5) ----------------------------

  parseGraphDecl(decorators) {
    this.validateDecoratorPlacement(decorators, ["IDENTIFIER"]);
    const declStart = decorators[0]?.start ?? this.current().start;
    // Graph files require at least one import (oracle graphFile shape).
    if (!this.seenImport) {
      this.fail(C.MissingImport, "Graph files require at least one import.", this.current());
    }
    if (this.at("static")) this.take();
    this.expectText("graph", "Expected 'graph'.");
    const name = this.current();
    if (!name || name.kind !== "IDENTIFIER") {
      this.fail(C.ExpectedGraphName, "Expected a graph name.", name);
    }
    this.take();
    const block = this.parseGraphBlock();
    return createNode(N.Graph, declStart, block.end, [...decorators, block]);
  }

  parseGraphBlock() {
    const open = this.expectText("{", "Expected '{' to start the graph body.");
    const members = [];
    while (!this.done() && !this.at("}")) {
      try {
        const decorators = this.parseDecorators();
        if (this.at("}")) break;
        if (this.at("var")) {
          this.fail(C.VarFieldInGraph, "'var' cannot declare a graph field; use 'name Type [= value]'.");
        }
        if (this.at("static")) this.take();
        if (this.at("func") || this.at("async")) {
          if (decorators.length) this.fail(C.MisplacedDecorator, "Decorators cannot precede a graph function.", decorators[0]);
          members.push(this.parseFunction([], { inGraph: true }));
        } else if (this.at("event")) {
          if (decorators.length) this.fail(C.MisplacedDecorator, "Decorators cannot precede an event listener.", decorators[0]);
          members.push(this.parseEvent([], { listener: true }));
        } else {
          this.validateDecoratorPlacement(decorators, ["READONLY", "IDENTIFIER"]);
          members.push(this.parseFieldLike(decorators));
        }
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    if (this.done()) this.fail(C.UnterminatedBlock, "Unterminated graph block.", open);
    const close = this.take();
    return createNode(N.GraphBlock, open.start, close.end, members);
  }

  parseDeclareGraph(decorators) {
    this.validateDecoratorPlacement(decorators, ["IDENTIFIER"]);
    const declStart = decorators[0]?.start ?? this.current().start;
    this.take(); // declare
    if (this.at("static")) this.take();
    this.expectText("graph", "Expected 'graph' after 'declare'.");
    const name = this.current();
    if (!name || name.kind !== "IDENTIFIER") this.fail(C.ExpectedGraphName, "Expected a graph name.", name);
    this.take();
    const open = this.expectText("{", "Expected '{' to start the declared graph body.");
    const members = [];
    while (!this.done() && !this.at("}")) {
      try {
        const memberDecorators = this.parseDecorators();
        if (this.at("}")) break;
        if (this.at("func") || this.at("async")) {
          members.push(this.parseFunction(memberDecorators, { declareGraph: true }));
        } else {
          this.validateDecoratorPlacement(memberDecorators, ["READONLY", "IDENTIFIER"]);
          members.push(this.parseFieldLike(memberDecorators));
        }
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    if (this.done()) this.fail(C.UnterminatedBlock, "Unterminated declared graph block.", open);
    const close = this.take();
    const block = createNode(N.DeclarationBlock, open.start, close.end, members);
    return createNode(N.Graph, declStart, close.end, [...decorators, block]);
  }

  /**
   * Field/property declaration: `name [":"] [type] ["=" expr]`.
   * @param {import("./ast.mjs").SyntaxNode[]} decorators
   */
  parseFieldLike(decorators) {
    const start = decorators[0]?.start ?? this.current()?.start ?? this.source.length;
    const name = this.expectName(C.ExpectedMemberName, "Expected a field name.");
    const children = [...decorators];
    let kind = N.Field;
    if (this.at(":")) {
      this.take();
      children.push(this.parseDomainType());
      kind = N.Property;
    } else if (this.at("=")) {
      // Shorthand field with initializer only (corpus-permissive).
    } else if (this.startsType(this.current())) {
      children.push(this.parseDomainType());
    } else {
      this.fail(C.ExpectedFieldType, "Expected a field type after the field name.");
    }
    if (this.at("=")) {
      this.take();
      children.push(this.readExpression({ callUsage: "value" }));
    }
    // Real-world corpus compatibility: tolerate optional trailing semicolon on field/property decls.
    if (this.at(";")) this.take();
    return createNode(kind, start, this.previous()?.end ?? name.end, children);
  }

  // ---- header declarations (GRAMMAR §4.2–§4.8) --------------------------

  parseDefine(decorators) {
    this.validateDecoratorPlacement(decorators, ["ACCEPT", "IDENTIFIER"]);
    const start = decorators[0]?.start ?? this.current().start;
    this.take(); // define
    const nameToken = this.expectName(C.ExpectedIdentifier, "Expected a type name after 'define'.");
    const nameNode = createNode(N.TypeRef, nameToken.start, nameToken.end, []);
    const children = [...decorators, nameNode];
    if (this.at(":")) {
      this.take();
      if (this.at("func") || (this.at("async") && this.peek(1)?.text === "func")) {
        children.push(this.parseFuncType());
        return createNode(N.FuncPointDefine, start, this.previous().end, children);
      }
      children.push(this.parseDomainType());
    }
    return createNode(N.TypeDefine, start, this.previous()?.end ?? nameToken.end, children);
  }

  parseAlias(decorators) {
    this.validateDecoratorPlacement(decorators, ["IDENTIFIER"]);
    const start = decorators[0]?.start ?? this.current().start;
    this.take(); // alias
    this.expectName(C.ExpectedIdentifier, "Expected an alias name.");
    this.expectText("=", "Expected '=' in an alias declaration.");
    const types = [this.parseDomainType()];
    while (this.at("&") || this.at("|")) {
      this.take();
      types.push(this.parseDomainType());
    }
    return createNode(N.AliasDefine, start, this.previous().end, [...decorators, ...types]);
  }

  parseEnum(decorators) {
    this.validateDecoratorPlacement(decorators, ["ACCEPT", "ELEMENT", "IDENTIFIER"]);
    const start = decorators[0]?.start ?? this.current().start;
    this.take(); // enum
    this.expectName(C.ExpectedIdentifier, "Expected an enum name.");
    const open = this.expectText("{", "Expected '{' to start the enum body.");
    const members = [];
    while (!this.done() && !this.at("}")) {
      try {
        if (this.at(",")) { this.take(); continue; }
        const memberDecorators = this.parseDecorators();
        if (this.at("}")) break;
        this.validateDecoratorPlacement(memberDecorators, ["IDENTIFIER"]);
        const memberStart = memberDecorators[0]?.start ?? this.current()?.start ?? this.source.length;
        this.expectName(C.ExpectedMemberName, "Expected an enum member name.");
        const children = [...memberDecorators];
        if (this.at("=")) {
          this.take();
          children.push(this.readExpression({ callUsage: "value" }));
        }
        members.push(createNode(N.EnumMember, memberStart, this.previous()?.end ?? memberStart, children));
        if (this.at(",")) this.take();
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    if (this.done()) this.fail(C.UnterminatedBlock, "Unterminated enum body.", open);
    const close = this.take();
    const block = createNode(N.DeclarationBlock, open.start, close.end, members);
    return createNode(N.Enum, start, close.end, [...decorators, block]);
  }

  parseTupleOrComponent(decorators, nodeKind) {
    // Tuples take no decorators at all (oracle); components take the
    // bridging/combine/custom family (GRAMMAR §4.5–§4.6).
    this.validateDecoratorPlacement(decorators,
      nodeKind === N.Tuple ? [] : ["BRIDGING", "COMBINE", "IDENTIFIER"]);
    const start = decorators[0]?.start ?? this.current().start;
    this.take(); // tuple | component
    this.expectName(C.ExpectedIdentifier, "Expected a declaration name.");
    const open = this.expectText("{", "Expected '{' to start the declaration body.");
    const members = [];
    while (!this.done() && !this.at("}")) {
      try {
        const memberDecorators = this.parseDecorators();
        if (this.at("}")) break;
        const head = this.current()?.text;
        if (head === "func" || head === "async") {
          if (memberDecorators.length) this.fail(C.MisplacedDecorator, "Decorators cannot precede a function member here.", memberDecorators[0]);
          members.push(this.parseFunction(memberDecorators, {}));
        } else if (head === "event") {
          if (memberDecorators.length) this.fail(C.MisplacedDecorator, "Decorators cannot precede an event member here.", memberDecorators[0]);
          members.push(this.parseEvent(memberDecorators, {}));
        } else if (head === "component") {
          members.push(this.parseTupleOrComponent(memberDecorators, N.Component));
        } else if (head === "tuple") {
          members.push(this.parseTupleOrComponent(memberDecorators, N.Tuple));
        } else if (head === "enum") {
          members.push(this.parseEnum(memberDecorators));
        } else {
          this.validateDecoratorPlacement(memberDecorators,
            nodeKind === N.Tuple ? [] : ["READONLY", "IDENTIFIER"]);
          members.push(this.parseFieldLike(memberDecorators));
        }
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    if (this.done()) this.fail(C.UnterminatedBlock, "Unterminated declaration body.", open);
    const close = this.take();
    const block = createNode(N.DeclarationBlock, open.start, close.end, members);
    return createNode(nodeKind, start, close.end, [...decorators, block]);
  }

  /**
   * @param {import("./ast.mjs").SyntaxNode[]} decorators
   * @param {{ inGraph?: boolean, declareGraph?: boolean }} options
   */
  parseFunction(decorators, options) {
    const start = decorators[0]?.start ?? this.current()?.start ?? this.source.length;
    let isAsync = false;
    if (this.at("async")) { this.take(); isAsync = true; }
    this.expectText("func", "Expected 'func'.");
    this.expectDottedName(C.ExpectedIdentifier, "Expected a function name.");
    const signature = this.parseSignature();
    const result = signature.children.find((child) => child.kind === N.Result);
    if (isAsync && result) {
      this.fail(C.AsyncResultNotAllowed, "An async function must not declare a result type.", { start: result.start, end: result.end });
    }
    const children = [...decorators, signature];
    if (options.declareGraph) {
      // declareGraphDefFunc carries an optional trailing `async`.
      if (this.at("async")) {
        this.take();
        if (result) this.fail(C.AsyncResultNotAllowed, "An async function must not declare a result type.", { start: result.start, end: result.end });
      }
    } else if (this.at("{")) {
      children.push(this.parseBlock(N.CodeBlock));
    } else if (options.inGraph) {
      this.fail(C.ExpectedFunctionBody, "A graph function needs a body block.");
    }
    return createNode(N.Function, start, this.previous()?.end ?? signature.end, children);
  }

  /**
   * @param {import("./ast.mjs").SyntaxNode[]} decorators
   * @param {{ listener?: boolean }} options
   */
  parseEvent(decorators, options) {
    const start = decorators[0]?.start ?? this.current()?.start ?? this.source.length;
    this.take(); // event
    this.expectDottedName(C.ExpectedIdentifier, "Expected an event name.");
    const params = this.parseParameterList(true);
    const children = [...decorators, params];
    if (this.at("{")) children.push(this.parseBlock(N.CodeBlock));
    // Real-world corpus compatibility: tolerate optional trailing semicolon on event decls.
    if (this.at(";")) this.take();
    void options;
    return createNode(N.EventListener, start, this.previous()?.end ?? params.end, children);
  }

  // ---- signatures & parameters (GRAMMAR §6) -----------------------------

  /**
   * `( params ) [result]`. A result counts only on the closing paren's line,
   * which keeps a following header declaration from being eaten as a type.
   */
  parseSignature() {
    const params = this.parseParameterList(false);
    const children = [params];
    let end = params.end;
    const next = this.current();
    const closeParen = this.previous();
    if (
      next && closeParen && next.text !== "{" &&
      !this.stream.hasLineBreakBetween(closeParen.end, next.start) &&
      this.startsType(next)
    ) {
      const type = this.parseDomainType();
      children.push(createNode(N.Result, type.start, type.end, [type]));
      end = type.end;
    }
    return createNode(N.Signature, params.start, end, children);
  }

  /** @param {boolean} eventParams */
  parseParameterList(eventParams) {
    const open = this.expectText("(", "Expected '(' to start the parameter list.");
    const params = [];
    if (this.at(")")) {
      const close = this.take();
      return createNode(N.ParameterList, open.start, close.end, params);
    }
    for (;;) {
      const paramStart = this.current()?.start ?? this.source.length;
      const children = [];
      if (!eventParams && this.at("out")) {
        this.take();
        if (!this.at("var")) this.fail(C.ExpectedVarAfterOut, "Expected 'var' after 'out' in a parameter.");
        this.take();
      } else if (eventParams && this.at("out")) {
        this.fail(C.UnexpectedOutInEventParameters, "Event parameters cannot use 'out var'.");
      }
      this.expectName(C.ExpectedIdentifier, "Expected a parameter name.");
      const current = this.current();
      if (!current || current.text === "," || current.text === ")" || current.text === "=") {
        this.fail(C.ExpectedParameterType, "Expected a parameter type.", current);
      }
      children.push(this.parseDomainType());
      if (this.at("=")) {
        if (eventParams) {
          this.fail(C.UnexpectedEventParameterDefault, "Event parameters cannot declare a default value.");
        }
        this.take();
        children.push(this.parseBasicLiteral());
      }
      params.push(createNode(N.Parameter, paramStart, this.previous()?.end ?? paramStart, children));
      if (this.at(",")) {
        this.failIfLeadingContinuation(this.current());
        const comma = this.take();
        if (this.at(")")) {
          this.fail(C.UnexpectedTrailingComma, "Parameter lists cannot end with a trailing comma.", comma);
        }
        continue;
      }
      if (this.at(")")) break;
      this.fail(C.ExpectedParameterSeparator, "Expected ',' or ')' in the parameter list.");
    }
    if (!this.at(")")) this.fail(C.ExpectedParameterListClose, "Expected ')' to close the parameter list.");
    // Oracle: a signature close on its own line is rejected; the final
    // parameter must hug ')' (no trailing comma either, handled above).
    const beforeClose = this.previous();
    if (params.length > 0 && beforeClose &&
        this.stream.hasLineBreakBetween(beforeClose.end, this.current().start)) {
      this.fail(C.IsolatedClose, "A parameter list closing ')' must hug the final parameter.", this.current());
    }
    const close = this.take();
    return createNode(N.ParameterList, open.start, close.end, params);
  }

  /** `basicLit` only (GRAMMAR §10.2): literal tokens, signed numbers, vector literals. */
  parseBasicLiteral() {
    const token = this.current();
    if (!token) this.fail(C.ExpectedBasicLiteralDefault, "Expected a literal default value.");
    if (VECTOR_HEADS.has(token.text) && this.peek(1)?.text === "{") {
      const head = this.take();
      const group = this.parseDelimitedGroup(N.Collection, "collection", head);
      return createNode(N.Expression, head.start, group.end, [group]);
    }
    if ((token.text === "-" || token.text === "+") && /_LIT$/.test(this.peek(1)?.kind ?? "")) {
      const sign = this.take();
      const literal = this.take();
      return createNode(N.Expression, sign.start, literal.end, []);
    }
    if (/_LIT$/.test(token.kind) || token.text === "true" || token.text === "false" || token.text === "nil") {
      this.take();
      return createNode(N.Expression, token.start, token.end, []);
    }
    return this.fail(C.ExpectedBasicLiteralDefault, "Expected a basic literal as the default value.", token);
  }

  // ---- types (GRAMMAR §9) ------------------------------------------------

  parseFuncType() {
    const start = this.current().start;
    if (this.at("async")) this.take();
    this.expectText("func", "Expected 'func'.");
    const signature = this.parseSignature();
    return createNode(N.FuncType, start, signature.end, [signature]);
  }

  parseDomainType() {
    const first = this.current();
    if (!first) this.fail(C.ExpectedIdentifier, "Expected a type.");
    if (first.text === "func" || (first.text === "async" && this.peek(1)?.text === "func")) {
      return this.parseFuncType();
    }
    if (!this.isNameToken(first) && !TYPE_KINDS.has(first.kind)) {
      this.fail(C.ExpectedIdentifier, "Expected a type name.", first);
    }
    this.take();
    let end = first.end;
    let lastSegment = first.text;
    // Dotted domain prefixes: StdLib.Foo, A.B.C
    while (this.at(".") && this.startsType(this.peek(1)) && this.isNameToken(this.peek(1))) {
      this.take();
      const segment = this.expectName(C.ExpectedIdentifier, "Expected a type name after '.'.");
      end = segment.end;
      lastSegment = segment.text;
    }
    const children = [];
    if (this.at("<")) {
      // Oracle: arbitrary `Foo<Bar>` is not a domainType — generics only
      // on List/Map/entity heads (GRAMMAR §9.2).
      if (!GENERIC_TYPE_HEADS.has(lastSegment)) {
        this.fail(C.ExpectedToken, `Type arguments are not allowed on '${lastSegment}'; only List, Map and entity are generic.`, this.current());
      }
      const args = this.parseTypeArguments(lastSegment);
      children.push(args);
      end = args.end;
    } else if (lastSegment === "List" || lastSegment === "Map") {
      this.fail(C.InvalidTypeArguments, `'${lastSegment}' requires type arguments.`, first);
    }
    return createNode(N.TypeRef, first.start, end, children);
  }

  /** @param {string} headName Generic head (`List`/`Map`/`entity`) for arity. */
  parseTypeArguments(headName) {
    const open = this.take(); // <
    const types = [];
    if (this.at(">")) {
      const close = this.take();
      this.fail(C.InvalidTypeArguments, `'${headName}' requires ${TYPE_ARGUMENT_COUNTS.get(headName)} type argument(s).`, close);
    }
    for (;;) {
      types.push(this.parseDomainType());
      if (this.at(",")) {
        this.failIfLeadingContinuation(this.current());
        const comma = this.take();
        if (this.at(">")) {
          this.fail(C.UnexpectedTrailingComma, "Type arguments cannot end with a trailing comma.", comma);
        }
        continue;
      }
      if (this.at(">")) break;
      this.fail(C.ExpectedToken, "Expected ',' or '>' in type arguments.");
    }
    const beforeClose = this.previous();
    if (types.length > 0 && beforeClose &&
        this.stream.hasLineBreakBetween(beforeClose.end, this.current().start)) {
      this.fail(C.IsolatedClose, "A type-argument closing '>' must hug the final type.", this.current());
    }
    const close = this.take();
    const expected = TYPE_ARGUMENT_COUNTS.get(headName);
    if (types.length !== expected) {
      this.fail(C.InvalidTypeArguments, `'${headName}' requires exactly ${expected} type argument(s) but got ${types.length}.`, close);
    }
    return createNode(N.TypeArguments, open.start, close.end, types);
  }

  // ---- blocks & statements (GRAMMAR §7) ----------------------------------

  /** @param {string} kind CodeBlock or other block node kind. */
  parseBlock(kind = N.CodeBlock) {
    const open = this.expectText("{", "Expected '{' to start the block.");
    const statements = [];
    while (!this.done() && !this.at("}")) {
      try {
        statements.push(this.parseStatement());
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    if (this.done()) this.fail(C.UnterminatedBlock, "Unterminated block.", open);
    const close = this.take();
    return createNode(kind, open.start, close.end, statements);
  }

  parseStatement() {
    const head = this.current();
    if (!head) this.fail(C.ExpectedExpression, "Expected a statement.");
    if (head.text === ";") {
      this.take();
      return createNode(N.ExpressionStatement, head.start, head.end, []);
    }
    if (head.text === "else") this.fail(C.OrphanElse, "'else' must follow an if block on the same line.", head);
    if (head.text === "case" || head.text === "default") {
      this.fail(C.UnexpectedSwitchClause, `'${head.text}' is only valid inside a switch block.`, head);
    }
    if (head.text === "switch") return this.parseSwitch();
    if (head.text === "return") return this.parseReturn();
    if (head.text === "break") { this.take(); return createNode(N.BreakStatement, head.start, head.end, []); }
    if (head.text === "continue") { this.take(); return createNode(N.ContinueStatement, head.start, head.end, []); }
    if (head.text === "var") return this.parseLocalVar();
    if (head.text === "if") return this.parseIf();
    if (head.text === "while") return this.parseWhile();
    if (head.text === "for") return this.parseFor();
    if (head.text === "(") {
      // Oracle-verified: a bare parenthesized expression statement (`(a + b)` / `(Draw())`) is rejected.
      // But real-world code uses parenthesized cast lvalues like `(x as T)[k] = v`.
      // Parse permissively, then reject only non-assignment statement forms.
      const startIndex = this.stream.index;
      const expr = this.readExpression({ callUsage: this.statementCallUsage(), allowPostfixEnd: true });
      const stmt = this.classifyExpressionStatement(expr, startIndex, this.stream.index);
      if (stmt.kind === N.Assignment || stmt.kind === N.FunctionPointAssignment) return stmt;
      this.fail(C.UnexpectedStatementStart, "Unexpected '(' at the start of a statement.", head);
    }
    if (INVALID_STATEMENT_STARTS.has(head.text)) {
      // Operators/separators cannot open a statement (oracle-pinned): a
      // line-leading `+`/`&&`/`.` after a broken expression lands here.
      this.fail(C.UnexpectedStatementStart, `Unexpected '${head.text}' at the start of a statement.`, head);
    }
    if (/_LIT$/.test(head.kind) || head.text === "true" || head.text === "false" || head.text === "nil") {
      this.fail(C.UnexpectedStatementStart, "Unexpected literal at the start of a statement.", head);
    }
    const startIndex = this.stream.index;
    const expr = this.readExpression({ callUsage: this.statementCallUsage(), allowPostfixEnd: true });
    return this.classifyExpressionStatement(expr, startIndex, this.stream.index);
  }

  parseReturn() {
    const head = this.take();
    const next = this.current();
    const children = [];
    if (next && next.line === head.line && next.text !== "}" && next.text !== ";") {
      children.push(this.readExpression({ callUsage: "value" }));
    }
    return createNode(N.ReturnStatement, head.start, this.previous()?.end ?? head.end, children);
  }

  parseLocalVar() {
    const head = this.take(); // var
    this.expectName(C.ExpectedIdentifier, "Expected a variable name after 'var'.");
    const children = [];
    if (this.at("=")) {
      this.take();
      children.push(this.readExpression({ callUsage: "value" }));
    } else if (this.startsType(this.current())) {
      children.push(this.parseDomainType());
      if (this.at("=")) {
        this.take();
        children.push(this.readExpression({ callUsage: "value" }));
      }
    }
    return createNode(N.LocalVariable, head.start, this.previous()?.end ?? head.end, children);
  }

  validateNoAssignmentInCondition(startIndex, endIndex) {
    // Brace depth only (v1/oracle semantics): `=` inside struct/composite
    // literals is legal, but parenthesized `(hp = 0)` is still rejected.
    let depth = 0;
    for (let i = startIndex; i < endIndex; i += 1) {
      const token = this.stream.tokens[i];
      if (token.text === "{") depth += 1;
      else if (token.text === "}") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (token.text === "=" || token.text === ":=")) {
        if (this.tolerant) {
          // Tolerant mode keeps the statement so the lint rule can warn
          // on it in the editor; strict mode aborts as before.
          const { line, column } = this.sourceText.offsetToLineCol(token.start);
          this.diagnostics.push({
            phase: "parse",
            code: C.AssignmentInCondition,
            message: `Assignment operator '${token.text}' is not allowed in a condition; use a comparison.`,
            start: token.start,
            end: token.end,
            line,
            column: column - 1,
          });
        } else {
          this.fail(C.AssignmentInCondition, `Assignment operator '${token.text}' is not allowed in a condition; use a comparison.`, token);
        }
      }
    }
  }

  parseIf() {
    const head = this.take();
    const conditionStart = this.stream.index;
    const condition = this.readExpression({ stopAtBrace: true, callUsage: "value" });
    this.validateNoAssignmentInCondition(conditionStart, this.stream.index);
    const block = this.parseBlock(N.CodeBlock);
    const children = [condition, block];
    if (this.at("else")) {
      const elseToken = this.current();
      const closeBrace = this.previous();
      if (closeBrace && this.stream.hasLineBreakBetween(closeBrace.end, elseToken.start)) {
        this.fail(C.ElseLineBreak, "'else' must follow its closing '}' on the same line.", elseToken);
      }
      this.take();
      if (this.at("if")) children.push(this.parseIf());
      else children.push(this.parseBlock(N.CodeBlock));
    }
    return createNode(N.IfStatement, head.start, this.previous()?.end ?? block.end, children);
  }

  parseWhile() {
    const head = this.take();
    const conditionStart = this.stream.index;
    const condition = this.readExpression({ stopAtBrace: true, callUsage: "value" });
    this.validateNoAssignmentInCondition(conditionStart, this.stream.index);
    const block = this.parseBlock(N.CodeBlock);
    return createNode(N.WhileStatement, head.start, block.end, [condition, block]);
  }

  parseFor() {
    const head = this.take();
    const header = this.readExpression({ stopAtBrace: true, allowComma: true, callUsage: "value" });
    const block = this.parseBlock(N.CodeBlock);
    return createNode(N.ForStatement, head.start, block.end, [header, block]);
  }

  parseSwitch() {
    const head = this.take();
    const subject = this.readExpression({ stopAtBrace: true, callUsage: "value" });
    if (!this.at("{")) this.fail(C.ExpectedSwitchBlock, "Expected '{' after the switch subject.");
    const open = this.take();
    const clauses = [];
    while (!this.done() && !this.at("}")) {
      const clauseHead = this.current();
      if (clauseHead.text !== "case" && clauseHead.text !== "default") {
        this.fail(C.ExpectedSwitchClause, "Expected 'case' or 'default' in a switch block.", clauseHead);
      }
      clauses.push(this.parseSwitchClause());
    }
    if (this.done()) this.fail(C.UnterminatedBlock, "Unterminated switch block.", open);
    const close = this.take();
    const block = createNode(N.SwitchBlock, open.start, close.end, clauses);
    return createNode(N.SwitchStatement, head.start, close.end, [subject, block]);
  }

  parseSwitchClause() {
    const head = this.take();
    const children = [];
    if (head.text === "case") {
      if (this.at(":") || this.at("}") || this.done()) {
        this.fail(C.ExpectedCaseExpression, "Expected a case expression before ':'.");
      }
      children.push(this.readExpression({ stopAtColon: true, callUsage: "value" }));
    }
    if (!this.at(":")) this.fail(C.ExpectedSwitchColon, "Expected ':' after the switch clause.");
    this.take();
    while (!this.done() && !this.at("}") && !this.at("case") && !this.at("default")) {
      try {
        children.push(this.parseStatement());
      } catch (error) {
        if (!(error instanceof ParseAbort) || !this.tolerant) throw error;
        this.recoverToNextLine();
      }
    }
    return createNode(N.SwitchClause, head.start, this.previous()?.end ?? head.end, children);
  }

  /**
   * Wrap a scanned expression in the statement kind its top-level operators imply.
   * @param {import("./ast.mjs").SyntaxNode} expr
   * @param {number} startIndex @param {number} endIndex
   */
  classifyExpressionStatement(expr, startIndex, endIndex) {
    const tokens = this.stream.tokens.slice(startIndex, endIndex);
    if (tokens.length === 0) return createNode(N.ExpressionStatement, expr.start, expr.end, [expr]);
    const last = tokens.at(-1);
    if (last.text === "++" || last.text === "--") {
      return createNode(N.SelfAssignment, expr.start, expr.end, [expr]);
    }
    let depth = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") depth = Math.max(0, depth - 1);
      else if (depth === 0 && ASSIGN_OPS.has(token.text)) {
        const rhs = tokens[i + 1];
        const kind = rhs && (rhs.text === "func" || rhs.text === "async")
          ? N.FunctionPointAssignment
          : N.Assignment;
        return createNode(kind, expr.start, expr.end, [expr]);
      }
    }
    return createNode(N.ExpressionStatement, expr.start, expr.end, [expr]);
  }

  // ---- expressions (GRAMMAR §8, §10) -------------------------------------

  /**
   * Decide bare-vs-value call usage for a statement by scanning ahead for
   * a top-level assignment operator (the trailing-comma contract, §12.5).
   * @returns {"bare" | "value"}
   */
  statementCallUsage() {
    let depth = 0;
    let previous = null;
    for (let i = this.stream.index; i < this.stream.tokens.length; i += 1) {
      const token = this.stream.tokens[i];
      if (depth === 0 && ASSIGN_OPS.has(token.text)) return "value";
      if (depth === 0 && (token.text === "}" || token.text === ";")) break;
      if (previous && depth === 0 &&
          this.stream.hasLineBreakBetween(previous.end, token.start) && !this.isContinuation(previous)) {
        break;
      }
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") depth = Math.max(0, depth - 1);
      previous = token;
    }
    return "bare";
  }

  /**
   * Scan an expression token sequence, building nested group/function
   * children. Stops at line breaks (unless the previous token continues
   * the expression), at `}`/`;`, and at caller-specific stop tokens.
   * @param {{ stopAtBrace?: boolean, stopAtColon?: boolean, allowComma?: boolean, callUsage?: "bare" | "value", allowPostfixEnd?: boolean }} options
   * @returns {import("./ast.mjs").SyntaxNode}
   */
  readExpression(options = {}) {
    const { stopAtBrace = false, stopAtColon = false, allowComma = false, callUsage, allowPostfixEnd = false } = options;
    const startToken = this.current();
    if (!startToken) this.fail(C.ExpectedExpression, "Expected an expression.");
    const startIndex = this.stream.index;
    const start = startToken.start;
    const children = [];
    let last = null;
    let angleDepth = 0;
    let lastWasGenericClose = false;

    while (!this.done()) {
      const token = this.current();
      if (token.text === "}" || token.text === ";") break;
      if (stopAtBrace && token.text === "{" &&
          !this.isCompositeBraceHead(last, this.stream.tokens[this.stream.index - 2] ?? null)) break;
      if (stopAtColon && token.text === ":") break;
      if (token.text === "," && !allowComma && angleDepth === 0) break;
      if (token.text === "<") angleDepth += 1;
      else if (token.text === ">" && angleDepth > 0) angleDepth -= 1;
      if (last && this.stream.hasLineBreakBetween(last.end, token.start) && !this.isContinuation(last)) {
        break;
      }
      // A generic-close '>' at end of line ends the expression like ')'
      // does (`... as List<X>` then the next statement): only postfix or
      // operator continuations may cross the break after it.
      if (lastWasGenericClose && last &&
          this.stream.hasLineBreakBetween(last.end, token.start) &&
          token.text !== "." && token.text !== "(" && token.text !== "[" &&
          !BINARY_OPS.has(token.text) && !ASSIGN_OPS.has(token.text)) {
        break;
      }

      if (token.text === "<" && this.looksLikeTypeArguments(last)) {
        children.push(this.parseDelimitedGroup(N.TypeArguments, "value"));
        last = this.previous();
        lastWasGenericClose = true;
        continue;
      }
      lastWasGenericClose = false;
      if (this.isAnonymousFunctionStart()) {
        // func(...) with a body => anonymous function literal; without body => function type.
        if (this.anonymousFunctionHasBody()) {
          children.push(this.parseAnonymousFunction());
        } else {
          children.push(this.parseFuncType());
        }
        last = this.previous();
        continue;
      }
      if (token.text === "(" || token.text === "[" || token.text === "{") {
        if (token.text === "[" && !last) {
          this.fail(C.InvalidIndexTarget, "Indexing requires a target expression.", token);
        }
        let kind = token.text === "(" ? N.Parenthesized : token.text === "[" ? N.Index : N.Collection;
        if (token.text === "{" && last?.text === "LocString") kind = N.LocalizedString;
        let usage;
        if (token.text === "{") usage = "collection";
        else if (token.text === "(" && last && !isCallBarrier(last)) usage = callUsage ?? "value";
        const group = this.parseDelimitedGroup(kind, usage, token.text === "{" ? last : null);
        if (token.text === "(" && last && !isCallBarrier(last)) group.kind = N.Call;
        children.push(group);
        last = this.previous();
        continue;
      }
      last = this.take();
    }

    // Zero tokens consumed means the stop condition fired immediately
    // (leading comma/colon/brace): that is an empty expression, never a
    // successful scan — otherwise statement loops would spin in place.
    if (this.stream.index === startIndex) {
      this.fail(C.ExpectedExpression, "Expected an expression.", startToken);
    }
    const endToken = this.previous();
    if (!endToken || endToken.end < start) {
      this.fail(C.ExpectedExpression, "Expected an expression.", startToken);
    }
    this.validateExpressionRange(startIndex, this.stream.index, allowPostfixEnd);
    return createNode(N.Expression, start, endToken.end, children);
  }

  /**
   * Whether the `<` at the cursor opens type arguments for `head` rather
   * than a comparison. Scans to the matching `>`: only names, commas and
   * nested angles may appear inside, and the token after the close must
   * be able to follow a generic (`Map<int>{...}`, `target<C> == nil`,
   * `as List<X>` at line end) — a bare operand cannot.
   * @param {import("../lex/tokens.mjs").Token | null} head
   */
  looksLikeTypeArguments(head) {
    // Heads: plain identifiers, type keywords, thisEntity/globalEntity
    // primaries, and a nested generic close (`List<List<int>>` outer scan).
    const headOk = head && (head.text === ">" || head.text === "thisEntity" ||
      head.text === "globalEntity" || TYPE_KINDS.has(head.kind));
    if (!headOk) return false;
    const tokens = this.stream.tokens;
    let depth = 0;
    let sawName = false;
    for (let i = this.stream.index + 1; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.text === "<") { depth += 1; continue; }
      if (token.text === ">") {
        if (depth === 0) {
          if (!sawName) return false;
          const after = tokens[i + 1];
          if (!after) return true;
          return AFTER_TYPE_ARGUMENTS.has(after.text) ||
            this.stream.hasLineBreakBetween(token.end, after.start);
        }
        depth -= 1;
        continue;
      }
      if (token.text === ",") continue;
      if (TYPE_KINDS.has(token.kind)) { sawName = true; continue; }
      return false;
    }
    return false;
  }

  /**
   * Whether a `{` after this token opens a composite literal instead of a
   * block. FC type names are PascalCase and generic heads end in `>`, while
   * condition expressions end in camelCase variables/calls — the oracle
   * accepts `if SpawnInfo{...}.x == 1 {}` and `if List<int>{...} {}`.
   * A name right after `.` is a member access (`spec.ZombieIsBoss`), never
   * a type head, so it is excluded via the preceding token.
   * @param {import("../lex/tokens.mjs").Token | null} token
   * @param {import("../lex/tokens.mjs").Token | null} beforeToken
   */
  isCompositeBraceHead(token, beforeToken) {
    if (!token) return false;
    if (beforeToken?.text === "." || beforeToken?.text === "as") return false;

    let headIsType = false;
    if (token.text === ">") {
      // Trace back to the matching '<': the brace is composite only when
      // that generic's head is a type primary (`List<int>{...}`), not a
      // cast target (`... as List<int> { ... }` is a block).
      const tokens = this.stream.tokens;
      let depth = 0;
      for (let i = this.stream.index - 1; i >= 0 && !headIsType; i -= 1) {
        if (tokens[i].text === ">") depth += 1;
        else if (tokens[i].text === "<") {
          depth -= 1;
          if (depth === 0) {
            const head = tokens[i - 1];
            if (!head || head.text === "as" || head.text === ".") return false;
            headIsType = this.isTypeHeadName(head);
          }
        }
      }
      if (!headIsType) return false;
    } else if (!this.isTypeHeadName(token)) {
      return false;
    }

    // A block body starts with a statement keyword; composite contents
    // never do (literal `true`/`nil` are values, not statement keywords).
    const firstInside = this.peek(1);
    if (firstInside && STATEMENT_KEYWORDS.has(firstInside.text)) return false;

    // Decisive signal: what follows the matching '}'. A composite literal
    // is an operand, so a continuation operator (or the real block '{')
    // follows; a statement block is followed by a new statement, 'else',
    // or the enclosing '}'.
    const tokens = this.stream.tokens;
    let depth = 0;
    for (let i = this.stream.index; i < tokens.length; i += 1) {
      if (tokens[i].text === "{") depth += 1;
      else if (tokens[i].text === "}") {
        depth -= 1;
        if (depth === 0) {
          const after = tokens[i + 1];
          if (!after) return false;
          return after.text === "{" || AFTER_COMPOSITE.has(after.text);
        }
      }
    }
    return false;
  }

  /** @param {import("../lex/tokens.mjs").Token} token */
  isTypeHeadName(token) {
    if (TYPE_KEYWORD_KINDS.has(token.kind)) return true;
    // Strict PascalCase only: `_SealVisual`-style variables start with '_'
    // and must not be mistaken for type heads.
    return this.isNameToken(token) && /^[A-Z][A-Za-z0-9]*$/.test(token.text);
  }

  /**
   * Reject an operator/separator token leading a new line where the
   * previous token already completed an item (oracle-pinned line-break
   * roles in parameter/type-argument lists).
   * @param {import("../lex/tokens.mjs").Token | null} token
   */
  failIfLeadingContinuation(token) {
    const previous = this.previous();
    if (token && previous && LEADING_CONTINUATION_TOKENS.has(token.text) &&
        this.stream.hasLineBreakBetween(previous.end, token.start)) {
      this.fail(C.LeadingContinuation, "Move the operator or separator to the previous line.", token);
    }
  }

  /** @param {import("../lex/tokens.mjs").Token} token */
  isContinuation(token) {
    return BINARY_OPS.has(token.text) || ASSIGN_OPS.has(token.text) ||
      token.text === "," || token.text === "." || token.text === "(" ||
      token.text === "[" || token.text === "{" || token.text === "<" || token.text === ">";
  }

  validateExpressionRange(startIndex, endIndex, allowPostfixEnd = false) {
    const all = this.stream.tokens;
    if (endIndex <= startIndex) return;
    const first = all[startIndex];
    if (BINARY_OPS.has(first.text) && !PREFIX_OPS.has(first.text) ||
        ASSIGN_OPS.has(first.text) || first.text === "." || first.text === ",") {
      this.fail(C.InvalidOperatorSequence, `Expected an operand before '${first.text}'.`, first);
    }
    const last = all[endIndex - 1];
    // A postfix update may only end a statement-level expression, never a
    // nested value position (`var c = a++`, `return a++` are rejected).
    if (!allowPostfixEnd && (last.text === "++" || last.text === "--")) {
      this.fail(C.InvalidOperatorSequence, "A postfix update must end its statement.", last);
    }
    if (BINARY_OPS.has(last.text) || ASSIGN_OPS.has(last.text) || last.text === "." || last.text === ",") {
      // A trailing '>'/'<' usually closes/opens a generic (`thisEntity<Entity>`,
      // `target<Collider>`); angle brackets are ambiguous with comparison
      // operators, so only unambiguous trailing operators fail here. A
      // trailing '+'/'-' is a missing operand, never a valid unary end.
      if (last.text !== ">" && last.text !== "<") {
        this.fail(C.InvalidOperatorSequence, `Expression ends after '${last.text}'.`, last);
      }
    }
    for (let i = startIndex + 1; i < endIndex; i += 1) {
      const prev = all[i - 1];
      const token = all[i];
      if (prev.text === "++" || prev.text === "--") {
        this.fail(C.InvalidOperatorSequence, "A postfix update must end its statement.", token);
      }
      const prevIsBinary = BINARY_OPS.has(prev.text) || ASSIGN_OPS.has(prev.text);
      const tokenIsBinary = BINARY_OPS.has(token.text) || ASSIGN_OPS.has(token.text);
      // '>'/'<' right before another operator is a generic boundary
      // (`target<Collider> == nil`), not a missing operand.
      const prevIsAngle = prev.text === ">" || prev.text === "<";
      if (prevIsBinary && tokenIsBinary && !prevIsAngle && !PREFIX_OPS.has(token.text) && !isShiftPair(prev.text, token.text)) {
        this.fail(C.InvalidOperatorSequence, `Expected an operand after '${prev.text}' but found '${token.text}'.`, token);
      }
      // Spaced `! =` is not `!=`: a `!` after a completed operand can only
      // be a mangled inequality (oracle rejects `a ! = b`).
      if (token.text === "!" && all[i + 1]?.text === "=" && endIndex > i + 1 &&
          (TYPE_KINDS.has(prev.kind) || /_LIT$/.test(prev.kind) ||
           prev.text === ")" || prev.text === "]" || prev.text === "}")) {
        this.fail(C.InvalidOperatorSequence, "Unexpected '!' between operands; use '!=' for inequality.", token);
      }
    }
  }

  parseAnonymousFunction() {
    const start = this.current().start;
    if (this.at("async")) this.take();
    this.expectText("func", "Expected 'func'.");
    const signature = this.parseSignature();
    if (!this.at("{")) this.fail(C.ExpectedBlock, "Expected '{' to start the anonymous function body.");
    const block = this.parseBlock(N.CodeBlock);
    return createNode(N.AnonymousFunction, start, block.end, [signature, block]);
  }

  /**
   * Split interior tokens on top-level commas. Angle depth counts only
   * glued `<` (type arguments), so spaced comparisons never swallow commas.
   * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
   * @returns {import("../lex/tokens.mjs").Token[][]}
   */
  splitTopLevelItems(tokens) {
    const items = [[]];
    let depth = 0;
    let angleDepth = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const prev = tokens[i - 1];
      if (token.text === "<" && prev && prev.end === token.start) angleDepth += 1;
      else if (token.text === ">" && angleDepth > 0 && prev && prev.end === token.start) angleDepth -= 1;
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") depth = Math.max(0, depth - 1);
      if (token.text === "," && depth === 0 && angleDepth === 0) {
        items.push([]);
        continue;
      }
      items.at(-1).push(token);
    }
    if (items.length > 1 && items.at(-1).length === 0) items.pop();
    return items;
  }

  /** @param {import("../lex/tokens.mjs").Token | null} head */
  isPlainStructHead(head) {
    if (!head) return false;
    if (head.text === ">" || head.text === "LocString") return false;
    if (VECTOR_HEADS.has(head.text) || GENERIC_TYPE_HEADS.has(head.text)) return false;
    return head.kind === "IDENTIFIER" || TYPE_KEYWORD_KINDS.has(head.kind);
  }

  /**
   * Oracle shape rules for brace groups (GRAMMAR §10.1): plain struct
   * composites carry named fields only (empty allowed); LocString is
   * exactly `key, {args}`. Bare/vector/generic composites stay positional.
   * @param {string} kind
   * @param {import("../lex/tokens.mjs").Token | null} head
   * @param {readonly import("../lex/tokens.mjs").Token[]} interior
   * @param {import("../lex/tokens.mjs").Token} open
   * @param {import("../lex/tokens.mjs").Token} close
   */
  /**
   * Index of `text` at bracket depth 0 within one item's tokens, or -1.
   * @param {readonly import("../lex/tokens.mjs").Token[]} item @param {string} text
   */
  topLevelIndexOf(item, text) {
    let depth = 0;
    for (let i = 0; i < item.length; i += 1) {
      const token = item[i];
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") depth -= 1;
      else if (depth === 0 && token.text === text) return i;
    }
    return -1;
  }

  /**
   * Whether a braced token run `{...}` (spanning the whole item) is a
   * positional list shape: no top-level `:` entry separator inside.
   * @param {readonly import("../lex/tokens.mjs").Token[]} item
   */
  isPositionalBraceItem(item) {
    if (item.length < 2 || item[0].text !== "{" || item.at(-1).text !== "}") return false;
    let depth = 0;
    for (let i = 0; i < item.length; i += 1) {
      const token = item[i];
      if (token.text === "{") depth += 1;
      else if (token.text === "}") {
        depth -= 1;
        if (depth === 0 && i !== item.length - 1) return false;
      }
    }
    if (depth !== 0) return false;
    return this.splitTopLevelItems(item.slice(1, -1))
      .every((row) => this.topLevelIndexOf(row, ":") < 0);
  }

  validateBraceGroup(kind, head, interior, open, close, collectionHead = null) {
    if (kind === N.LocalizedString || head?.text === "LocString") {
      const items = this.splitTopLevelItems(interior);
      // Oracle form: LocString{key, {args}} or LocString{key, List<T>{...}},
      // and the argument collection must be a positional list (never a map).
      let valid = items.length === 2 && items[0].length > 0;
      if (valid) {
        const args = items[1];
        const bareList = this.isPositionalBraceItem(args);
        let typedList = false;
        if (!bareList && args.length > 2 && args[0].text === "List" && args[1].text === "<") {
          let angleDepth = 0;
          let closeIndex = -1;
          for (let i = 1; i < args.length; i += 1) {
            if (args[i].text === "<") angleDepth += 1;
            else if (args[i].text === ">") {
              angleDepth -= 1;
              if (angleDepth === 0) { closeIndex = i; break; }
            }
          }
          const inner = closeIndex > 1 ? args.slice(2, closeIndex) : [];
          const argCount = this.splitTopLevelItems(inner).filter((row) => row.length > 0).length;
          typedList = closeIndex > 1 && argCount === 1 &&
            this.isPositionalBraceItem(args.slice(closeIndex + 1));
        }
        valid = bareList || typedList;
      }
      if (!valid) {
        this.fail(C.InvalidLocalizedString, "Localized string literals require the form LocString{key, {args}} with a positional argument list.", close);
      }
      return;
    }
    // Generic constructors: List/Map composites need complete type
    // arguments and entries matching the constructor shape (oracle).
    if (collectionHead && (collectionHead.token?.text === "List" || collectionHead.token?.text === "Map")) {
      const name = collectionHead.token.text;
      if (!collectionHead.angleArgs) {
        this.fail(C.InvalidTypeArguments, `'${name}' collection literals require type arguments, e.g. ${name}<T>{...}.`, collectionHead.token);
      }
      const argCount = this.splitTopLevelItems(collectionHead.angleArgs)
        .filter((row) => row.length > 0).length;
      const expected = TYPE_ARGUMENT_COUNTS.get(name);
      if (argCount !== expected) {
        this.fail(C.InvalidTypeArguments, `'${name}' requires exactly ${expected} type argument(s) but got ${argCount}.`, open);
      }
      for (const row of this.splitTopLevelItems(interior)) {
        if (row.length === 0) continue;
        const colon = this.topLevelIndexOf(row, ":");
        const assignment = this.topLevelIndexOf(row, "=");
        const bad = name === "Map"
          ? colon <= 0 || colon === row.length - 1
          : colon >= 0 || assignment >= 0;
        if (bad) {
          this.fail(C.ExpectedStructField, `${name} collection entry does not match its constructor.`, row[0] ?? open);
        }
      }
      return;
    }
    if (!this.isPlainStructHead(head)) return;
    if (interior.length === 0) return;
    for (const item of this.splitTopLevelItems(interior)) {
      const nameOk = item[0] && this.isNameToken(item[0]);
      if (!nameOk || item[1]?.text !== "=") {
        this.fail(
          C.ExpectedStructField,
          `Struct literal '${head.text}' requires named fields (field = value).`,
          item[0] ?? open,
        );
      }
    }
  }

  /**
   * Constructor token for the `{` at `openIndex`: the name token itself, or
   * (for `Name<...>{...}`) the name before the matching `<` plus the angle
   * interior tokens. @param {number} openIndex Index of `{` in the stream.
   */
  collectionHead(openIndex) {
    const tokens = this.stream.tokens;
    let i = openIndex - 1;
    if (tokens[i]?.text !== ">") return { token: tokens[i] ?? null, angleArgs: null };
    const gtIndex = i;
    let depth = 0;
    while (i >= 0) {
      if (tokens[i].text === ">") depth += 1;
      else if (tokens[i].text === "<") {
        depth -= 1;
        if (depth === 0) break;
      }
      i -= 1;
    }
    if (i < 0) return { token: null, angleArgs: null };
    return { token: tokens[i - 1] ?? null, angleArgs: tokens.slice(i + 1, gtIndex) };
  }

  /**
   * Arity check for a TypeArguments group consumed from an expression
   * (`as List<object>`, `entity<Player>` targets): the head is the token
   * before `<`; List/entity take 1 argument, Map takes 2 (GRAMMAR §9.2).
   * @param {number} interiorStart Stream index just past `<`.
   */
  validateTypeArgumentCounts(interiorStart) {
    const tokens = this.stream.tokens;
    const head = tokens[interiorStart - 2];
    const expected = head ? TYPE_ARGUMENT_COUNTS.get(head.text) : undefined;
    if (expected === undefined) return;
    const interior = tokens.slice(interiorStart, this.stream.index - 1);
    const count = this.splitTopLevelItems(interior).filter((row) => row.length > 0).length;
    if (count !== expected) {
      this.fail(C.InvalidTypeArguments,
        `'${head.text}' requires exactly ${expected} type argument(s) but got ${count}.`,
        tokens[this.stream.index - 1] ?? head);
    }
  }

  /**
   * Validate each top-level comma item inside a delimited group with the
   * expression-range rules (trailing operators, binary/binary pairs,
   * postfix position). Items are stream-index ranges between top-level
   * commas (glued angles do not split). A trailing empty item (trailing
   * comma) is skipped; other empty items are errors. Items containing an
   * anonymous-function body are skipped: their statements were already
   * validated as statements when the body was parsed.
   * @param {number} startIndex First interior token index.
   * @param {number} endIndex Close-token index (exclusive).
   */
  validateDelimitedItems(startIndex, endIndex) {
    const tokens = this.stream.tokens;
    const ranges = [];
    let depth = 0;
    let angleDepth = 0;
    let itemStart = startIndex;
    for (let i = startIndex; i < endIndex; i += 1) {
      const token = tokens[i];
      const prev = tokens[i - 1];
      if (token.text === "<" && prev && prev.end === token.start) angleDepth += 1;
      else if (token.text === ">" && angleDepth > 0 && prev && prev.end === token.start) angleDepth -= 1;
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") depth = Math.max(0, depth - 1);
      if (token.text === "," && depth === 0 && angleDepth === 0) {
        ranges.push([itemStart, i]);
        itemStart = i + 1;
      }
    }
    ranges.push([itemStart, endIndex]);
    ranges.forEach(([from, to], index) => {
      const isLast = index === ranges.length - 1;
      if (from >= to) {
        if (!isLast) {
          this.fail(C.ExpectedExpression, "Expected an expression between commas.", tokens[from] ?? null);
        }
        return;
      }
      // Skip items containing an anonymous-function body at relative depth 0.
      let relDepth = 0;
      let sawFunc = false;
      for (let i = from; i < to; i += 1) {
        const text = tokens[i].text;
        if (text === "(" || text === "[" || text === "{") {
          if (text === "{" && relDepth === 0 && sawFunc) return;
          relDepth += 1;
        } else if (text === ")" || text === "]" || text === "}") relDepth -= 1;
        else if (relDepth === 0 && text === "func") sawFunc = true;
      }
      this.validateExpressionRange(from, to, false);
    });
  }

  /**
   * Consume one balanced delimited group starting at the current token.
   * Validates the close/trailing-comma contract (GRAMMAR §12.5,
   * oracle-probed): isolated closes need a trailing comma in collections
   * and bare calls and are forbidden elsewhere; value calls, grouping,
   * indexes and type arguments hug their close with no trailing comma.
   * @param {string} kind Node kind for the group node.
   * @param {"bare" | "value" | "collection"} [usage]
   * @param {import("../lex/tokens.mjs").Token | null} [head] Token right before
   *   `{` (the composite head); drives struct/LocString shape validation.
   */
  parseDelimitedGroup(kind, usage, head = null) {
    const open = this.take();
    const interiorStart = this.stream.index;
    let prevToken = null;
    const closeText = { "(": ")", "[": "]", "{": "}", "<": ">" }[open.text];
    const children = [];
    let angleDepth = 0;
    while (!this.done()) {
      const token = this.current();
      // Nested generics (`List<entity<T>>`) share the same delimiter pair:
      // only the '>' that returns depth to zero closes this group.
      if (open.text === "<") {
        if (token.text === "<") angleDepth += 1;
        else if (token.text === ">") {
          if (angleDepth === 0) break;
          angleDepth -= 1;
        }
        this.take();
        continue;
      }
      if (token.text === closeText) break;
      if ((token.text === "}" && closeText !== "}") || (token.text === ")" && closeText !== ")") || (token.text === "]" && closeText !== "]")) {
        this.fail(C.UnterminatedDelimited, `Unterminated '${open.text}' group.`, open);
      }
      // Oracle: operators/separators leading a line inside a group are
      // rejected (`Run(1\n, 2)`, `a\n. b`); a unary +/- right after a
      // separator on the new line stays legal (`{\n-1}`).
      if (prevToken && LEADING_CONTINUATION_TOKENS.has(token.text) &&
          this.stream.hasLineBreakBetween(prevToken.end, token.start) &&
          !((token.text === "+" || token.text === "-") &&
            (prevToken.text === "," || prevToken.text === "(" || prevToken.text === "{"))) {
        this.fail(C.LeadingContinuation, "Move the operator or separator to the previous line.", token);
      }
      if (this.isAnonymousFunctionStart()) {
        // func(...) with a body => anonymous function literal; without body => function type.
        if (this.anonymousFunctionHasBody()) {
          children.push(this.parseAnonymousFunction());
        } else {
          children.push(this.parseFuncType());
        }
        prevToken = this.previous();
        continue;
      }
      if (token.text === "<" && this.looksLikeTypeArguments(prevToken)) {
        // Mirror readExpression: generics inside delimited groups are real
        // TypeArguments nodes (printer glue + arity validation), never raw
        // operator tokens.
        children.push(this.parseDelimitedGroup(N.TypeArguments, "value"));
        prevToken = this.previous();
        continue;
      }
      if (token.text === "(" || token.text === "[" || token.text === "{") {
        // Nested call classification mirrors readExpression: a '(' after a
        // non-barrier token is a call, not grouping (printer glues it).
        const childKind = token.text === "("
          ? (prevToken && !isCallBarrier(prevToken) ? N.Call : N.Parenthesized)
          : token.text === "[" ? N.Index : N.Collection;
        const childUsage = token.text === "{" ? "collection" : token.text === "(" ? "value" : undefined;
        const childHead = token.text === "{" ? prevToken : null;
        if (token.text === "{" && prevToken?.text === "LocString") {
          children.push(this.parseDelimitedGroup(N.LocalizedString, childUsage, childHead));
        } else {
          children.push(this.parseDelimitedGroup(childKind, childUsage, childHead));
        }
        prevToken = this.previous();
        continue;
      }
      prevToken = this.take();
    }
    if (this.done()) this.fail(C.UnterminatedDelimited, `Unterminated '${open.text}' group.`, open);
    const close = this.take();
    this.validateDelimitedItems(interiorStart, this.stream.index - 1);
    if (open.text === "{") {
      this.validateBraceGroup(kind, head, this.stream.tokens.slice(interiorStart, this.stream.index - 1),
        open, close, this.collectionHead(interiorStart - 1));
    }
    if (kind === N.TypeArguments && open.text === "<") {
      this.validateTypeArgumentCounts(interiorStart);
    }
    // Close/trailing-comma contract (oracle-pinned 1.12.0): a closing
    // delimiter on its own line is an isolated close — collections and
    // bare calls accept it only with a trailing comma; value calls,
    // grouping, indexes and type arguments must hug the final token and
    // never take a trailing comma. Hug closes are always legal, even
    // when the group spans lines (`Use(a ||\n b)`).
    const beforeClose = this.stream.tokens[this.stream.index - 2] ?? null;
    const hasTrailingComma = beforeClose?.text === ",";
    const interiorEmpty = this.stream.index - 1 <= interiorStart;
    // Isolated close = close alone on its line with NO trailing comma;
    // a trailing-comma close on its own line is the canonical multiline
    // form for collections and bare calls.
    const closeOnOwnLine = !interiorEmpty && beforeClose !== null && !hasTrailingComma &&
      this.stream.hasLineBreakBetween(beforeClose.end, close.start);
    if (open.text === "{") {
      if (kind === N.LocalizedString) {
        if (hasTrailingComma) {
          this.fail(C.UnexpectedTrailingComma, "Localized string literals cannot end with a trailing comma.", beforeClose);
        }
        if (closeOnOwnLine) {
          this.fail(C.IsolatedClose, "A localized string closing '}' must hug its final token.", close);
        }
      } else if (closeOnOwnLine) {
        this.fail(C.ExpectedTrailingComma, "A collection closing '}' on its own line requires a trailing comma.", close);
      }
    } else if (open.text === "(") {
      if (usage === "bare") {
        if (closeOnOwnLine) {
          this.fail(C.ExpectedTrailingComma, "A bare-call closing ')' on its own line requires a trailing comma.", close);
        }
      } else {
        if (hasTrailingComma) {
          this.fail(C.UnexpectedTrailingComma, "This group cannot end with a trailing comma.", beforeClose);
        }
        if (closeOnOwnLine) {
          this.fail(C.IsolatedClose, "The closing ')' must hug its final token.", close);
        }
      }
    } else if (open.text === "[" || open.text === "<") {
      if (hasTrailingComma) {
        this.fail(C.UnexpectedTrailingComma, "This group cannot end with a trailing comma.", beforeClose);
      }
      if (closeOnOwnLine) {
        this.fail(C.IsolatedClose, `The closing '${closeText}' must hug its final token.`, close);
      }
    }
    return createNode(kind, open.start, close.end, children);
  }
}

/** Tokens after which `(` opens grouping, not a call. */
const CALL_BARRIER_TEXTS = new Set([
  "return", "var", "if", "while", "for", "switch", "case", "out", "typeof",
  "!", "~", "&&", "||", "=",
]);

/** @param {import("../lex/tokens.mjs").Token} token */
function isCallBarrier(token) {
  return CALL_BARRIER_TEXTS.has(token.text) || BINARY_OPS.has(token.text) || ASSIGN_OPS.has(token.text);
}

/** @param {string} a @param {string} b */
function isShiftPair(a, b) {
  return (a === "<" && b === "<") || (a === ">" && b === ">");
}
