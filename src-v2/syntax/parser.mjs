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
import { createTokenStream } from "./token-stream.mjs";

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
const STATEMENT_KEYWORDS = new Set([
  "for", "if", "while", "switch", "var", "return", "break", "continue",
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
 * @param {{ tolerant?: boolean }} [options]
 * @returns {{ tree: import("./ast.mjs").SyntaxNode | null, diagnostics: object[] }}
 */
export function parseSource(source, kind = "fcg", options = {}) {
  if (typeof source !== "string") throw new TypeError("FC source must be a string");
  if (kind !== "fcg" && kind !== "fcc") throw new TypeError("kind must be fcg or fcc");
  const parser = new Parser(source, kind, options?.tolerant === true);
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
  /** @param {string} source @param {"fcg" | "fcc"} kind @param {boolean} tolerant */
  constructor(source, kind, tolerant) {
    this.source = source;
    this.kind = kind;
    this.tolerant = tolerant;
    this.sourceText = createSourceText(source);
    const { stream, lexDiagnostics } = createTokenStream(source);
    this.stream = stream;
    /** @type {object[]} */
    this.lexDiagnostics = lexDiagnostics;
    /** @type {object[]} */
    this.diagnostics = [];
    this.lastAbortLine = 1;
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
    this.diagnostics.push({ phase: "parse", code, message, start, end, line, column });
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
    return token !== null && (TYPE_KINDS.has(token.kind) || token.text === "func");
  }

  isAnonymousFunctionStart() {
    if (this.at("async") && this.peek(1)?.text === "func") {
      return this.peek(2)?.text === "(";
    }
    return this.at("func") && this.peek(1)?.text === "(";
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
    let depth = 1;
    while (!this.done()) {
      const token = this.current();
      if (token.text === "[") depth += 1;
      else if (token.text === "]") {
        depth -= 1;
        if (depth === 0) {
          const close = this.take();
          return createNode(N.Decorator, open.start, close.end, []);
        }
      }
      this.take();
    }
    return this.fail(C.UnterminatedDelimited, "Unterminated decorator.", open);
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
    return createNode(N.Import, start.start, end, []);
  }

  // ---- graph declarations (GRAMMAR §4.9, §5) ----------------------------

  parseGraphDecl(decorators) {
    const declStart = decorators[0]?.start ?? this.current().start;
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
      children.push(this.readExpression({}));
    }
    return createNode(kind, start, this.previous()?.end ?? name.end, children);
  }

  // ---- header declarations (GRAMMAR §4.2–§4.8) --------------------------

  parseDefine(decorators) {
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
        const memberStart = memberDecorators[0]?.start ?? this.current()?.start ?? this.source.length;
        this.expectName(C.ExpectedMemberName, "Expected an enum member name.");
        const children = [...memberDecorators];
        if (this.at("=")) {
          this.take();
          children.push(this.readExpression({}));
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
          members.push(this.parseFunction(memberDecorators, {}));
        } else if (head === "event") {
          members.push(this.parseEvent(memberDecorators, {}));
        } else if (head === "component") {
          members.push(this.parseTupleOrComponent(memberDecorators, N.Component));
        } else if (head === "tuple") {
          members.push(this.parseTupleOrComponent(memberDecorators, N.Tuple));
        } else if (head === "enum") {
          members.push(this.parseEnum(memberDecorators));
        } else {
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
        this.take();
        if (this.at(")")) break;
        continue;
      }
      if (this.at(")")) break;
      this.fail(C.ExpectedParameterSeparator, "Expected ',' or ')' in the parameter list.");
    }
    if (!this.at(")")) this.fail(C.ExpectedParameterListClose, "Expected ')' to close the parameter list.");
    const close = this.take();
    return createNode(N.ParameterList, open.start, close.end, params);
  }

  /** `basicLit` only (GRAMMAR §10.2): literal tokens, signed numbers, vector literals. */
  parseBasicLiteral() {
    const token = this.current();
    if (!token) this.fail(C.ExpectedBasicLiteralDefault, "Expected a literal default value.");
    if (VECTOR_HEADS.has(token.text) && this.peek(1)?.text === "{") {
      const head = this.take();
      const group = this.parseDelimitedGroup(N.Collection);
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
    // Dotted domain prefixes: StdLib.Foo, A.B.C
    while (this.at(".") && this.startsType(this.peek(1)) && this.isNameToken(this.peek(1))) {
      this.take();
      end = this.expectName(C.ExpectedIdentifier, "Expected a type name after '.'.").end;
    }
    const children = [];
    if (this.at("<")) {
      const args = this.parseTypeArguments();
      children.push(args);
      end = args.end;
    }
    return createNode(N.TypeRef, first.start, end, children);
  }

  parseTypeArguments() {
    const open = this.take(); // <
    const types = [];
    if (this.at(">")) {
      const close = this.take();
      return createNode(N.TypeArguments, open.start, close.end, types);
    }
    for (;;) {
      types.push(this.parseDomainType());
      if (this.at(",")) {
        this.take();
        if (this.at(">")) break;
        continue;
      }
      if (this.at(">")) break;
      this.fail(C.ExpectedToken, "Expected ',' or '>' in type arguments.");
    }
    const close = this.take();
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
      // Oracle-verified: a statement may not start with a parenthesized
      // expression (`(a + b)` / `(Draw())` are rejected by 1.12.0), despite
      // the older GRAMMAR §7.3 note. Grouping remains fine mid-expression.
      this.fail(C.UnexpectedStatementStart, "Unexpected '(' at the start of a statement.", head);
    }
    if (/_LIT$/.test(head.kind) || head.text === "true" || head.text === "false" || head.text === "nil") {
      this.fail(C.UnexpectedStatementStart, "Unexpected literal at the start of a statement.", head);
    }
    const startIndex = this.stream.index;
    const expr = this.readExpression({});
    return this.classifyExpressionStatement(expr, startIndex, this.stream.index);
  }

  parseReturn() {
    const head = this.take();
    const next = this.current();
    const children = [];
    if (next && next.line === head.line && next.text !== "}" && next.text !== ";") {
      children.push(this.readExpression({}));
    }
    return createNode(N.ReturnStatement, head.start, this.previous()?.end ?? head.end, children);
  }

  parseLocalVar() {
    const head = this.take(); // var
    this.expectName(C.ExpectedIdentifier, "Expected a variable name after 'var'.");
    const children = [];
    if (this.at("=")) {
      this.take();
      children.push(this.readExpression({}));
    } else if (this.startsType(this.current())) {
      children.push(this.parseDomainType());
      if (this.at("=")) {
        this.take();
        children.push(this.readExpression({}));
      }
    }
    return createNode(N.LocalVariable, head.start, this.previous()?.end ?? head.end, children);
  }

  validateNoAssignmentInCondition(startIndex, endIndex) {
    let depth = 0;
    for (let i = startIndex; i < endIndex; i += 1) {
      const token = this.stream.tokens[i];
      if (token.text === "{" || token.text === "(" || token.text === "[") depth += 1;
      else if (token.text === "}" || token.text === ")" || token.text === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (token.text === "=" || token.text === ":=")) {
        this.fail(C.AssignmentInCondition, `Assignment operator '${token.text}' is not allowed in a condition; use a comparison.`, token);
      }
    }
  }

  parseIf() {
    const head = this.take();
    const conditionStart = this.stream.index;
    const condition = this.readExpression({ stopAtBrace: true });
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
    const condition = this.readExpression({ stopAtBrace: true });
    this.validateNoAssignmentInCondition(conditionStart, this.stream.index);
    const block = this.parseBlock(N.CodeBlock);
    return createNode(N.WhileStatement, head.start, block.end, [condition, block]);
  }

  parseFor() {
    const head = this.take();
    const header = this.readExpression({ stopAtBrace: true, allowComma: true });
    const block = this.parseBlock(N.CodeBlock);
    return createNode(N.ForStatement, head.start, block.end, [header, block]);
  }

  parseSwitch() {
    const head = this.take();
    const subject = this.readExpression({ stopAtBrace: true });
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
      children.push(this.readExpression({ stopAtColon: true }));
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
   * Scan an expression token sequence, building nested group/function
   * children. Stops at line breaks (unless the previous token continues
   * the expression), at `}`/`;`, and at caller-specific stop tokens.
   * @param {{ stopAtBrace?: boolean, stopAtColon?: boolean, allowComma?: boolean }} options
   * @returns {import("./ast.mjs").SyntaxNode}
   */
  readExpression(options = {}) {
    const { stopAtBrace = false, stopAtColon = false, allowComma = false } = options;
    const startToken = this.current();
    if (!startToken) this.fail(C.ExpectedExpression, "Expected an expression.");
    const startIndex = this.stream.index;
    const start = startToken.start;
    const children = [];
    let last = null;
    let angleDepth = 0;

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
      // A generic-close '>' at end of line does not continue into the next
      // statement (`... as List<X>` then `for ...`): statement keywords
      // always start a fresh statement after a line break.
      if (last?.text === ">" && STATEMENT_KEYWORDS.has(token.text) &&
          this.stream.hasLineBreakBetween(last.end, token.start)) {
        break;
      }

      if (this.isAnonymousFunctionStart()) {
        children.push(this.parseAnonymousFunction());
        last = this.previous();
        continue;
      }
      if (token.text === "(" || token.text === "[" || token.text === "{") {
        if (token.text === "[" && !last) {
          this.fail(C.InvalidIndexTarget, "Indexing requires a target expression.", token);
        }
        let kind = token.text === "(" ? N.Parenthesized : token.text === "[" ? N.Index : N.Collection;
        if (token.text === "{" && last?.text === "LocString") kind = N.LocalizedString;
        const group = this.parseDelimitedGroup(kind);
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
    this.validateExpressionRange(startIndex, this.stream.index);
    return createNode(N.Expression, start, endToken.end, children);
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

  /** @param {import("../lex/tokens.mjs").Token} token */
  isContinuation(token) {
    return BINARY_OPS.has(token.text) || ASSIGN_OPS.has(token.text) ||
      token.text === "," || token.text === "." || token.text === "(" ||
      token.text === "[" || token.text === "{" || token.text === "<" || token.text === ">";
  }

  validateExpressionRange(startIndex, endIndex) {
    const tokens = this.stream.tokens.slice(startIndex, endIndex);
    if (tokens.length === 0) return;
    const first = tokens[0];
    if (BINARY_OPS.has(first.text) && !PREFIX_OPS.has(first.text) ||
        ASSIGN_OPS.has(first.text) || first.text === "." || first.text === ",") {
      this.fail(C.InvalidOperatorSequence, `Expected an operand before '${first.text}'.`, first);
    }
    const last = tokens.at(-1);
    if (BINARY_OPS.has(last.text) || ASSIGN_OPS.has(last.text) || last.text === "." || last.text === ",") {
      // A trailing '>'/'<' usually closes/opens a generic (`thisEntity<Entity>`,
      // `target<Collider>`); angle brackets are ambiguous with comparison
      // operators, so only unambiguous trailing operators fail here.
      if (!PREFIX_OPS.has(last.text) && last.text !== ">" && last.text !== "<") {
        this.fail(C.InvalidOperatorSequence, `Expression ends after '${last.text}'.`, last);
      }
    }
    for (let i = 1; i < tokens.length; i += 1) {
      const prev = tokens[i - 1];
      const token = tokens[i];
      if (prev.text === "++" || prev.text === "--") {
        this.fail(C.InvalidOperatorSequence, "A postfix update must end its statement.", token);
      }
      const prevIsBinary = BINARY_OPS.has(prev.text) || ASSIGN_OPS.has(prev.text);
      const tokenIsBinary = BINARY_OPS.has(token.text) || ASSIGN_OPS.has(token.text);
      // '>'/'<' right before another operator is a generic boundary
      // (`target<Collider> == nil`), not a missing operand.
      const prevIsAngle = prev.text === ">" || prev.text === "<";
      if (prevIsBinary && tokenIsBinary && !prevIsAngle && !PREFIX_OPS.has(token.text) && !isShiftPair(prev.text, token.text)) {
        this.fail(C.InvalidOperatorSequence, `Unexpected operator '${token.text}' after '${prev.text}'.`, token);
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
   * Consume one balanced delimited group starting at the current token.
   * @param {string} kind Node kind for the group node.
   */
  parseDelimitedGroup(kind) {
    const open = this.take();
    const closeText = { "(": ")", "[": "]", "{": "}" }[open.text];
    const children = [];
    while (!this.done() && !this.at(closeText)) {
      const token = this.current();
      if ((token.text === "}" && closeText !== "}") || (token.text === ")" && closeText !== ")") || (token.text === "]" && closeText !== "]")) {
        this.fail(C.UnterminatedDelimited, `Unterminated '${open.text}' group.`, open);
      }
      if (this.isAnonymousFunctionStart()) {
        children.push(this.parseAnonymousFunction());
        continue;
      }
      if (token.text === "(" || token.text === "[" || token.text === "{") {
        const childKind = token.text === "(" ? N.Parenthesized : token.text === "[" ? N.Index : N.Collection;
        children.push(this.parseDelimitedGroup(childKind));
        continue;
      }
      this.take();
    }
    if (this.done()) this.fail(C.UnterminatedDelimited, `Unterminated '${open.text}' group.`, open);
    const close = this.take();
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
