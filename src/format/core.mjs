/**
 * @fileoverview Printer core: part partitioning, entry/block layout,
 * group items, logical chains and alignment. Node-family specifics live
 * in `families/*.mjs` handlers dispatched from here — adding a node kind
 * means adding one handler entry there, not editing this machinery.
 */

import {
  concat, emptyText, flatWidthOf, group, hardline, ifBreak, indent, line, softline, spaceText, text, verbatim,
} from "./doc.mjs";
import {
  COMMENT_KINDS, buildParts, countBlanksInRange, hasLineBreakInRange,
} from "./parts.mjs";
import { BLOCK_KINDS, GROUP_KINDS, separator as separateParts } from "./spacing.mjs";
import { expressionHandlers } from "./families/expressions.mjs";
import { statementHandlers } from "./families/statements.mjs";
import { declarationHandlers } from "./families/declarations.mjs";

const HANDLERS = { ...expressionHandlers, ...statementHandlers, ...declarationHandlers };

const ENTRY_KINDS = new Set([
  "Import", "Graph", "TypeDefine", "AliasDefine", "FuncPointDefine", "Enum",
  "Tuple", "Component", "Function", "EventListener", "Field", "Property",
  "ReturnStatement", "BreakStatement", "ContinueStatement",
  "ExpressionStatement", "LocalVariable", "Assignment", "SelfAssignment",
  "FunctionPointAssignment", "IfStatement", "ForStatement", "WhileStatement",
  "SwitchStatement",
]);

const OPERATOR_TIERS = Object.freeze({
  "&&": 0, "||": 0, "|": 1, "^": 2, "&": 3, "+": 4, "-": 4, "*": 5, "/": 5, "%": 5,
});
const PREFIX_CONTEXT_TEXTS = new Set([
  "=", ":=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=",
  "+", "-", "*", "/", "%", "&", "|", "^", "&&", "||", "==", "!=", "<", ">",
  "<=", ">=", "as", "in", "!", "~", "return", "(", "[", "{", ",", ":",
]);
/** Widest name/type column spread alignment will pad across (else normal spacing). */
const MAX_ALIGNMENT_GAP = 30;

/** Lower-bound index of the first token with end > offset (tokens are sorted). */
function tokenIndexAfter(tokens, offset) {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (tokens[mid].end <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

export class PrinterContext {
  /**
   * @param {{
   *   source: string,
   *   tokens: readonly import("../lex/tokens.mjs").Token[],
   *   style: import("./style.mjs").FormatStyle,
   *   ignored: readonly { start: number, end: number, absolute?: boolean }[]
   * }} args
   */
  constructor({ source, tokens, style, ignored }) {
    this.source = source;
    this.tokens = tokens;
    this.style = style;
    this.ignored = ignored;
    this.partsCache = new WeakMap();
  }

  /** @param {import("./doc.mjs").Doc} doc @returns {number} */
  width(doc) {
    return flatWidthOf(doc);
  }

  /** @returns {import("../lex/tokens.mjs").Token[]} */
  get syntaxTokens() {
    if (!this._syntaxTokens) {
      this._syntaxTokens = this.tokens.filter((token) => token.channel === "syntax");
    }
    return this._syntaxTokens;
  }

  /**
   * @param {number} start @param {number} end
   * @returns {import("../lex/tokens.mjs").Token[]}
   */
  syntaxTokensBetween(start, end) {
    const from = tokenIndexAfter(this.syntaxTokens, start);
    const result = [];
    for (let i = from; i < this.syntaxTokens.length; i += 1) {
      const token = this.syntaxTokens[i];
      if (token.start >= end) break;
      result.push(token);
    }
    return result;
  }

  /**
   * @param {import("../syntax/ast.mjs").SyntaxNode} node
   * @param {number} [start] @param {number} [end]
   * @returns {import("./parts.mjs").Part[]}
   */
  parts(node, start = node.start, end = node.end) {
    let byRange = this.partsCache.get(node);
    if (!byRange) {
      byRange = new Map();
      this.partsCache.set(node, byRange);
    }
    const key = start + ":" + end;
    let cached = byRange.get(key);
    if (!cached) {
      cached = buildParts(this.source, this.tokens, node.children, start, end, this.ignored);
      byRange.set(key, cached);
    }
    return cached;
  }

  /** @param {import("../syntax/ast.mjs").SyntaxNode} node @returns {import("./parts.mjs").Part[]} */
  partsOf(node) {
    return this.parts(node, node.start, node.end);
  }

  /**
   * Index range [from, to) into syntaxTokens covering [start, end),
   * found by binary search (no allocation, unlike slicing the tokens).
   * @param {number} start @param {number} end
   * @returns {[number, number]}
   */
  syntaxIndexRange(start, end) {
    const tokens = this.syntaxTokens;
    let lo = 0;
    let hi = tokens.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (tokens[mid].end <= start) lo = mid + 1;
      else hi = mid;
    }
    const from = lo;
    hi = tokens.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (tokens[mid].start < end) lo = mid + 1;
      else hi = mid;
    }
    return [from, lo];
  }

  /**
   * First/last syntax tokens of a delimited node span.
   * @param {import("../syntax/ast.mjs").SyntaxNode} node
   * @returns {{ open: import("../lex/tokens.mjs").Token | null, close: import("../lex/tokens.mjs").Token | null }}
   */
  openClose(node) {
    const [from, to] = this.syntaxIndexRange(node.start, node.end);
    return { open: this.syntaxTokens[from] ?? null, close: this.syntaxTokens[to - 1] ?? null };
  }

  /** @param {import("../syntax/ast.mjs").SyntaxNode} tree @returns {import("./doc.mjs").Doc} */
  printFile(tree) {
    return this.printEntries(this.partsOf(tree), "File");
  }

  /**
   * @param {import("../syntax/ast.mjs").SyntaxNode} node
   * @param {"bare" | "value"} [hint] Call-usage hint for the trailing-comma contract.
   * @returns {import("./doc.mjs").Doc}
   */
  printNode(node, hint) {
    // A pragma-protected entry prints byte-for-byte; enclosing blocks
    // still format normally (entries are widened by collectPragmas).
    if (ENTRY_KINDS.has(node.kind)) {
      const range = this.ignored.find((r) => r.start < node.end && r.end > node.start);
      if (range && range.start <= node.start && range.end >= node.end) {
        return verbatim(this.source.slice(node.start, node.end), range.absolute === true);
      }
    }
    const handler = HANDLERS[node.kind];
    if (handler) return handler(this, node, hint);
    if (BLOCK_KINDS.has(node.kind)) return this.printBlock(node);
    if (GROUP_KINDS.has(node.kind)) return this.printGroup(node, hint);
    return this.printGeneric(node);
  }

  /** @param {import("../syntax/ast.mjs").SyntaxNode} node @returns {import("./doc.mjs").Doc} */
  printGeneric(node) {
    const parts = this.partsOf(node);
    return group(this.printParts(parts, node.kind), this.logicalMode(parts));
  }

  /**
   * @param {import("./parts.mjs").Part} part
   * @param {string} owner
   * @param {"bare" | "value"} [callHint] Usage inherited from an enclosing
   *   expression statement; threaded through the Expression wrapper so the
   *   trailing-comma contract sees the outermost context.
   * @returns {import("./doc.mjs").Doc}
   */
  printPart(part, owner, callHint) {
    if (part.type === "ignored") return verbatim(part.text, part.absolute === true);
    if (part.type === "node") {
      let hint = callHint;
      if (part.node.kind === "Call" && !hint) {
        hint = owner === "ExpressionStatement" ? "bare" : "value";
      }
      if (part.node.kind === "Expression" && (hint === "bare" || owner === "ExpressionStatement")) {
        hint = "bare";
      }
      return this.printNode(part.node, hint);
    }
    return COMMENT_KINDS.has(part.token.kind) || part.token.line !== part.token.endLine
      ? verbatim(part.text)
      : text(part.text);
  }

  /**
   * @param {readonly import("./parts.mjs").Part[]} parts
   * @param {string} owner
   * @returns {import("./doc.mjs").Doc}
   */
  printSequence(parts, owner, hint) {
    const docs = [];
    let previous;
    let beforePrevious;
    for (const part of parts) {
      if (previous) docs.push(separateParts(this.source, this.style, previous, part, owner, beforePrevious));
      docs.push(this.printPart(part, owner, hint));
      beforePrevious = previous;
      previous = part;
    }
    return concat(...docs);
  }

  /** Break opportunities at the lowest-binding operator tier present. */
  expressionBreaks(parts) {
    let bestTier = Infinity;
    let best = [];
    let foundLogical = false;
    for (let i = 1; i < parts.length - 1; i += 1) {
      const part = parts[i];
      if (part.type !== "token") continue;
      const tier = OPERATOR_TIERS[part.text];
      if (tier === undefined) continue;
      if (PREFIX_CONTEXT_TEXTS.has(parts[i - 1].text)) continue;
      if (tier === 0) foundLogical = true;
      if (tier < bestTier) {
        bestTier = tier;
        best = [i];
        if (tier === 0) {
          for (let j = i + 1; j < parts.length - 1; j += 1) {
            const next = parts[j];
            if (next.type === "token" && (next.text === "&&" || next.text === "||") &&
                !PREFIX_CONTEXT_TEXTS.has(parts[j - 1].text)) {
              best.push(j);
            }
          }
          break;
        }
      } else if (tier === bestTier) {
        best.push(i);
      }
    }
    void foundLogical;
    return best;
  }

  /** @param {readonly import("./parts.mjs").Part[]} parts @returns {"auto" | "always" | "never"} */
  logicalMode(parts) {
    for (let i = 1; i < parts.length - 1; i += 1) {
      const part = parts[i];
      if (part.type === "token" && (part.text === "&&" || part.text === "||")) {
        return this.style.wrap.conditions;
      }
    }
    return "auto";
  }

  /**
   * Print a part sequence, breaking at lowest-tier operators with
   * continuation indent on subsequent operands (GRAMMAR §12.6–§12.7).
   * @param {readonly import("./parts.mjs").Part[]} parts
   * @param {string} owner
   * @returns {import("./doc.mjs").Doc}
   */
  printParts(parts, owner, hint) {
    const breaks = this.expressionBreaks(parts);
    if (breaks.length === 0) return this.printSequence(parts, owner, hint);
    const docs = [];
    let start = 0;
    for (let i = 0; i <= breaks.length; i += 1) {
      const end = i < breaks.length ? breaks[i] + 1 : parts.length;
      const operand = parts.slice(start, end);
      if (start > 0) {
        const sep = separateParts(this.source, this.style, parts[start - 1], parts[start], owner, parts[start - 2]);
        docs.push(sep.type === "text" ? (sep.value ? line : softline) : sep);
      }
      docs.push(group(this.printParts(operand, owner, hint), this.logicalMode(operand)));
      start = end;
    }
    return concat(docs[0], indent(concat(...docs.slice(1)), this.style.continuationIndent));
  }

  /** Boundary between two block/file entries, honouring blank-line policy. */
  entryBoundary(previous, entry, owner) {
    if (entry.type === "token" && COMMENT_KINDS.has(entry.token.kind) &&
        !hasLineBreakInRange(this.source, previous.end, entry.start)) {
      return text("  ");
    }
    const blanks = countBlanksInRange(this.source, previous.end, entry.start);
    let policy = "preserve";
    const prevIsImport = previous.node?.kind === "Import";
    const entryIsImport = entry.node?.kind === "Import";
    if (owner === "File" && prevIsImport && entry.node && !entryIsImport) {
      policy = this.style.blankLines.afterImports;
    } else if (owner === "GraphBlock" &&
        ((previous.node && ["Function", "EventListener"].includes(previous.node.kind)) ||
         (entry.node && ["Function", "EventListener"].includes(entry.node.kind)))) {
      policy = this.style.blankLines.betweenFunctions;
    } else if (["GraphBlock", "DeclarationBlock"].includes(owner) && previous.node && entry.node) {
      policy = this.style.blankLines.betweenMembers;
    }
    const requested = policy === "always" ? Math.max(1, blanks) : policy === "never" ? 0 : blanks;
    const blankCount = Math.min(this.style.blankLines.maxConsecutive, requested);
    return concat(hardline, ...Array(blankCount).fill(hardline));
  }

  /**
   * @param {readonly import("./parts.mjs").Part[]} parts
   * @param {string} owner
   * @returns {import("./doc.mjs").Doc}
   */
  printEntries(parts, owner) {
    const aligned = this.alignedEntryDocs(parts, owner);
    const docs = [];
    let previous;
    for (const entry of parts) {
      if (previous) docs.push(this.entryBoundary(previous, entry, owner));
      docs.push(aligned.get(entry) ?? this.printPart(entry, owner));
      previous = entry;
    }
    return concat(...docs);
  }

  /**
   * Alignment overrides for consecutive field/enum entries in a block.
   * Runs split on blank lines (measured between adjacent parts, comments
   * included) and on non-alignable members; comments inside a run do not
   * split it. Each run aligns independently.
   * @param {readonly import("./parts.mjs").Part[]} parts
   * @param {string} owner
   * @returns {Map<import("./parts.mjs").Part, import("./doc.mjs").Doc>}
   */
  alignedEntryDocs(parts, owner) {
    const result = new Map();
    const alignEnums = owner === "DeclarationBlock" && this.style.alignment.enums;
    const alignFields = (owner === "GraphBlock" || owner === "DeclarationBlock") &&
      this.style.alignment.fields;
    if (!alignEnums && !alignFields) return result;
    const isAlignable = (part) => part.type === "node" &&
      ((alignEnums && part.node.kind === "EnumMember") ||
        (alignFields && (part.node.kind === "Field" || part.node.kind === "Property")));

    let run = [];
    const flush = () => {
      if (run.length >= 2) this.alignEntryRun(run, result);
      run = [];
    };
    let previous;
    for (const part of parts) {
      if (run.length > 0 && previous &&
          countBlanksInRange(this.source, previous.end, part.start) >= 1) {
        flush();
      }
      if (isAlignable(part)) run.push(part);
      else if (part.type === "node") flush();
      previous = part;
    }
    flush();
    return result;
  }

  /**
   * Emit aligned docs for one run (all enum members or all fields).
   * @param {import("./parts.mjs").Part[]} run
   * @param {Map<import("./parts.mjs").Part, import("./doc.mjs").Doc>} result
   */
  alignEntryRun(run, result) {
    if (run[0].node.kind === "EnumMember") this.alignEnumRun(run, result);
    else this.alignFieldRun(run, result);
  }

  /** `name = value` column alignment for one enum run. */
  alignEnumRun(run, result) {
    const rows = [];
    for (const entry of run) {
      const entryParts = this.partsOf(entry.node);
      const eqIndex = entryParts.findIndex((p) => p.type === "token" && p.text === "=");
      if (eqIndex <= 0) continue;
      const nameDoc = this.printSequence(entryParts.slice(0, eqIndex), entry.node.kind);
      const width = this.width(nameDoc);
      if (!Number.isFinite(width)) return;
      rows.push({ entry, width, nameDoc, valueParts: entryParts.slice(eqIndex + 1) });
    }
    if (rows.length < 2) return;
    const widths = rows.map((r) => r.width);
    const max = Math.max(...widths);
    if (max - Math.min(...widths) > MAX_ALIGNMENT_GAP) return;
    const assignSpacing = this.style.spacing.assignment === "compact" ? "=" : " = ";
    for (const row of rows) {
      result.set(row.entry, concat(
        row.nameDoc,
        text(" ".repeat(max - row.width) + assignSpacing),
        this.printSequence(row.valueParts, row.entry.node.kind),
      ));
    }
  }

  /** Name/type/value column alignment for one field run. */
  alignFieldRun(run, result) {
    const rows = [];
    for (const entry of run) {
      const entryParts = this.partsOf(entry.node);
      const eqIndex = entryParts.findIndex((p) => p.type === "token" && p.text === "=");
      const hasAssign = eqIndex > 0;
      const declParts = hasAssign ? entryParts.slice(0, eqIndex) : entryParts;
      let nameIndex = 0;
      while (nameIndex < declParts.length && declParts[nameIndex].type === "node" &&
             declParts[nameIndex].node.kind === "Decorator") {
        nameIndex += 1;
      }
      if (nameIndex >= declParts.length) return;
      const nameDoc = this.printSequence([declParts[nameIndex]], entry.node.kind);
      const nameWidth = this.width(nameDoc);
      if (!Number.isFinite(nameWidth)) return;
      const typeParts = declParts.slice(nameIndex + 1);
      let typeDoc = null;
      let typeWidth = 0;
      if (typeParts.length > 0) {
        typeDoc = this.printSequence(typeParts, entry.node.kind);
        typeWidth = this.width(typeDoc);
        if (!Number.isFinite(typeWidth)) return;
      }
      rows.push({
        entry,
        decoratorParts: declParts.slice(0, nameIndex),
        nameDoc,
        nameWidth,
        typeDoc,
        typeWidth,
        hasType: typeParts.length > 0,
        hasAssign,
        valueParts: hasAssign ? entryParts.slice(eqIndex + 1) : [],
      });
    }
    const nameWidths = rows.map((r) => r.nameWidth);
    const maxName = Math.max(...nameWidths);
    if (maxName - Math.min(...nameWidths) > MAX_ALIGNMENT_GAP) return;
    const typedRows = rows.filter((r) => r.hasType);
    const alignTypes = typedRows.length >= 2;
    const maxType = alignTypes ? Math.max(...typedRows.map((r) => r.typeWidth)) : 0;
    if (alignTypes &&
        maxType - Math.min(...typedRows.map((r) => r.typeWidth)) > MAX_ALIGNMENT_GAP) return;
    const assignSpacing = this.style.spacing.assignment === "compact" ? "=" : " = ";
    for (const row of rows) {
      const segments = [];
      if (row.decoratorParts.length > 0) {
        segments.push(this.printSequence(row.decoratorParts, row.entry.node.kind), text(" "));
      }
      segments.push(row.nameDoc);
      if (row.hasType) {
        segments.push(text(" ".repeat(maxName - row.nameWidth) + " "), row.typeDoc);
        if (row.hasAssign) {
          const padType = alignTypes ? " ".repeat(maxType - row.typeWidth) : "";
          segments.push(text(padType + assignSpacing),
            this.printSequence(row.valueParts, row.entry.node.kind));
        }
      } else if (row.hasAssign) {
        segments.push(text(" ".repeat(maxName - row.nameWidth) + assignSpacing),
          this.printSequence(row.valueParts, row.entry.node.kind));
      }
      result.set(row.entry, concat(...segments));
    }
  }

  /** @param {import("../syntax/ast.mjs").SyntaxNode} node @returns {import("./doc.mjs").Doc} */
  printBlock(node) {
    const { open, close } = this.openClose(node);
    if (!open || !close) return text("{}");
    const entries = this.parts(node, open.end, close.start);
    if (entries.length === 0) return text("{}");
    return concat(
      text("{"),
      indent(concat(hardline, this.printEntries(entries, node.kind)), 1),
      hardline,
      text("}"),
    );
  }

  /** Switch block: clauses flush with the switch statement (GRAMMAR §7.10 snippet). */
  printSwitchBlock(node) {
    const { open, close } = this.openClose(node);
    if (!open || !close) return text("{}");
    const entries = this.parts(node, open.end, close.start);
    if (entries.length === 0) return text("{}");
    return concat(text("{"), hardline, this.printEntries(entries, "SwitchBlock"), hardline, text("}"));
  }

  /** Switch clause: header line, body indented one extra level. */
  printSwitchClause(node) {
    const parts = this.partsOf(node);
    const colonIndex = parts.findIndex((p) => p.type === "token" && p.text === ":");
    const headerParts = colonIndex >= 0 ? parts.slice(0, colonIndex + 1) : parts;
    const bodyParts = colonIndex >= 0 ? parts.slice(colonIndex + 1) : [];
    const headerDoc = this.printSequence(headerParts, node.kind);
    const bodyNodes = bodyParts.filter((p) => p.type === "node" || p.type === "ignored");
    if (bodyNodes.length === 0 && !bodyParts.some((p) => p.type === "token")) return headerDoc;
    if (bodyParts.length === 0) return headerDoc;
    return concat(headerDoc, indent(concat(hardline, this.printEntries(bodyParts, node.kind)), 1));
  }

  /**
   * Find the opener matching the last syntax token of a group node span.
   * @returns {{ open: object, close: object, openIndex: number } | null}
   */
  findGroupOpenClose(node) {
    const tokens = this.syntaxTokens;
    const [from, to] = this.syntaxIndexRange(node.start, node.end);
    if (to - from < 2) return null;
    const close = tokens[to - 1];
    const openerFor = { ")": "(", "]": "[", "}": "{", ">": "<" }[close.text];
    if (!openerFor) return null;
    let depth = 0;
    for (let i = to - 1; i >= from; i -= 1) {
      if (tokens[i].text === close.text) depth += 1;
      else if (tokens[i].text === openerFor) {
        depth -= 1;
        if (depth === 0) return { open: tokens[i], close, openIndex: i - from };
      }
    }
    return null;
  }

  /** Mandatory source boundary: one hardline plus capped blank lines. */
  sourceBreak(start, end) {
    const blanks = countBlanksInRange(this.source, start, end);
    return concat(
      hardline,
      ...Array(Math.min(blanks, this.style.blankLines.maxConsecutive)).fill(hardline),
    );
  }

  /**
   * `wrap.parameters: "preserve"` (v1 contract): direct source breaks
   * between parameter tokens survive at the same positions, spacing and
   * structural indentation normalize, width never forces new breaks.
   */
  printPreservedParameterList(node, open, close, interior, headDoc) {
    const docs = [];
    let previous = { type: "token", token: open, text: open.text, start: open.start, end: open.end };
    let beforePrevious;
    let hasDirectBreak = false;
    for (const part of interior) {
      const hadBreak = hasLineBreakInRange(this.source, previous.end, part.start);
      hasDirectBreak ||= hadBreak;
      docs.push(
        hadBreak
          ? this.sourceBreak(previous.end, part.start)
          : separateParts(this.source, this.style, previous, part, node.kind, beforePrevious),
        this.printPart(part, node.kind),
      );
      beforePrevious = previous;
      previous = part;
    }
    const closing = hasLineBreakInRange(this.source, previous.end, close.start)
      ? this.sourceBreak(previous.end, close.start)
      : emptyText;
    const content = concat(...docs);
    return group(
      concat(headDoc, text(open.text), hasDirectBreak ? indent(content, 1) : content, closing, text(close.text)),
      "never",
    );
  }

  /** Split interior parts into comma-separated items (dropping a trailing comma). */
  splitItems(parts) {
    const items = [[]];
    for (const part of parts) {
      if (part.type === "token" && part.text === ",") items.push([]);
      else items.at(-1).push(part);
    }
    if (items.length > 1 && items.at(-1).length === 0) items.pop();
    if (items.length === 1 && items[0].length === 0) return [];
    return items;
  }

  /** @param {"auto" | "always" | "never" | "preserve"} setting @param {boolean} hasBreak */
  wrapMode(setting, hasBreak) {
    if (setting === "preserve") return hasBreak ? "always" : "never";
    return setting;
  }

  /**
   * Alignment for collection entries: pad before ':'/'=' to a shared
   * column. Padding lives in `ifBreak` so flat collections keep normal
   * punctuation; the spaces around the separator come from the real
   * separator rules (compact assignment stays compact). Alignment is
   * all-or-nothing: every row must share one separator spelling.
   * @returns {import("./doc.mjs").Doc[] | null}
   */
  alignCollectionItems(items, kind) {
    if (kind !== "Collection" || !this.style.alignment.collections) return null;
    const rows = items.map((itemParts) => {
      const sepIndex = itemParts.findIndex((p) =>
        p.type === "token" && (p.text === ":" || p.text === "="));
      if (sepIndex <= 0) return null;
      const keyDoc = group(this.printParts(itemParts.slice(0, sepIndex), kind), "never");
      const width = this.width(keyDoc);
      return Number.isFinite(width)
        ? { sepIndex, sepText: itemParts[sepIndex].text, width, keyDoc }
        : null;
    });
    if (rows.length === 0 || rows.some((r) => !r) ||
        rows.some((r) => r.sepText !== rows[0].sepText)) return null;
    const max = Math.max(...rows.map((r) => r.width));
    return items.map((itemParts, index) => {
      const row = rows[index];
      const sepPart = itemParts[row.sepIndex];
      const valueParts = itemParts.slice(row.sepIndex + 1);
      const beforeSep = separateParts(this.source, this.style,
        itemParts[row.sepIndex - 1], sepPart, kind, itemParts[row.sepIndex - 2]);
      const afterSep = valueParts.length > 0
        ? separateParts(this.source, this.style, sepPart, valueParts[0], kind, itemParts[row.sepIndex - 1])
        : emptyText;
      return concat(
        row.keyDoc,
        ifBreak(text(" ".repeat(max - row.width))),
        beforeSep,
        text(row.sepText),
        afterSep,
        group(this.printParts(valueParts, kind), this.logicalMode(valueParts)),
      );
    });
  }

  /** Collection with inner comments: rows keep leading/trailing attachment. */
  printCommentedCollection(node, open, close, interior, headParts) {
    const rows = [];
    let row = { parts: [], leading: [], trailing: [] };
    let boundary = open.end;
    for (const part of interior) {
      if (part.type === "token" && part.text === ",") {
        row.end = part.end;
        row.comma = part;
        rows.push(row);
        row = { parts: [], leading: [], trailing: [] };
        boundary = part.end;
      } else if (part.type === "token" && COMMENT_KINDS.has(part.token.kind) && row.parts.length === 0) {
        if (rows.length > 0 && !hasLineBreakInRange(this.source, boundary, part.start)) {
          rows.at(-1).trailing.push(part);
        } else {
          row.leading.push(part);
        }
        boundary = part.end;
      } else {
        row.parts.push(part);
      }
    }
    const footer = row.parts.length === 0 ? row.leading : [];
    if (row.parts.length > 0) rows.push(row);

    const aligned = this.style.alignment.collections && rows.length > 0
      ? this.alignCollectionItems(rows.map((r) => r.parts), node.kind)
      : null;

    const docs = [];
    let previousEnd = open.end;
    rows.forEach((r, index) => {
      for (const comment of r.leading) {
        docs.push(this.sourceBreak(previousEnd, comment.start), this.printPart(comment, node.kind));
        previousEnd = comment.end;
      }
      docs.push(
        this.sourceBreak(previousEnd, r.parts[0].start),
        aligned?.[index] ?? group(this.printParts(r.parts, node.kind), this.logicalMode(r.parts)),
        text(","),
      );
      previousEnd = r.end ?? r.parts.at(-1).end;
      let lastTrailingEnd = null;
      for (const comment of r.trailing) {
        docs.push(
          r.comma
            ? separateParts(this.source, this.style, r.comma, comment, node.kind, r.parts.at(-1))
            : spaceText,
          this.printPart(comment, node.kind));
        lastTrailingEnd = comment.end;
      }
      if (lastTrailingEnd !== null) previousEnd = lastTrailingEnd;
    });
    for (const comment of footer) {
      docs.push(this.sourceBreak(previousEnd, comment.start), this.printPart(comment, node.kind));
      previousEnd = comment.end;
    }
    const closing = this.sourceBreak(previousEnd, close.start);
    const headDoc = headParts.length ? this.printSequence(headParts, node.kind) : emptyText;
    return concat(headDoc, text(open.text), indent(concat(...docs), 1), closing, text(close.text));
  }

  /**
   * Print a delimited group node (call, collection, parameter list, …)
   * applying the trailing-comma contract of GRAMMAR §12.5.
   * @param {import("../syntax/ast.mjs").SyntaxNode} node
   * @param {"bare" | "value"} [hint]
   * @returns {import("./doc.mjs").Doc}
   */
  printGroup(node, hint) {
    const found = this.findGroupOpenClose(node);
    if (!found) return this.printGeneric(node);
    const { open, close } = found;
    const headParts = this.parts(node, node.start, open.start);
    const interior = this.parts(node, open.end, close.start);
    const kind = node.kind;

    if (interior.some((p) => p.type === "ignored")) {
      return verbatim(this.source.slice(node.start, node.end));
    }
    // Groups containing a multiline literal keep their exact bytes (v1
    // contract): reflowing around raw bytes could corrupt the literal's
    // line structure. Same for any multiline group under preserve-breaks.
    const [from, to] = this.syntaxIndexRange(node.start, node.end);
    const hasMultilineLit = this.syntaxTokens.slice(from, to).some(
      (token) => token.kind.endsWith("_LIT") && token.line !== token.endLine);
    if (hasMultilineLit ||
        (this.style.lineBreaks === "preserve" &&
         hasLineBreakInRange(this.source, node.start, node.end))) {
      return verbatim(this.source.slice(node.start, node.end));
    }
    const hasComment = interior.some((p) => p.type === "token" && COMMENT_KINDS.has(p.token.kind));
    if (hasComment && kind === "Collection") {
      return this.printCommentedCollection(node, open, close, interior, headParts);
    }
    if (hasComment && kind !== "Collection") {
      // Safety fallback (v1 contract): commented non-collection groups keep
      // their exact bytes rather than risking comment re-attachment.
      return verbatim(this.source.slice(node.start, node.end));
    }

    const headDoc = headParts.length ? this.printSequence(headParts, kind) : emptyText;
    if (kind === "Parenthesized") {
      // Grouping parens never break right after '(' (v1 contract): only
      // logical operators inside may break, with continuation indent.
      return group(
        concat(headDoc, text(open.text), this.printParts(interior, kind), text(close.text)),
        this.logicalMode(interior),
      );
    }
    if (kind === "ParameterList" && this.style.wrap.parameters === "preserve") {
      return this.printPreservedParameterList(node, open, close, interior, headDoc);
    }
    if (kind === "Decorator") {
      return group(concat(headDoc, text(open.text), this.printSequence(interior, kind), text(close.text)), "never");
    }

    const items = this.splitItems(interior);
    if (items.length === 0) {
      return concat(headDoc, text(open.text + close.text));
    }

    let mode = "never";
    let trailingAllowed = false;
    const hasBreak = hasLineBreakInRange(this.source, open.end, close.start);
    if (kind === "Call") {
      trailingAllowed = hint === "bare";
      mode = this.wrapMode(this.style.wrap.calls, hasBreak);
    } else if (kind === "Collection" || kind === "LocalizedString") {
      trailingAllowed = kind === "Collection";
      const setting = this.style.wrap.collections;
      mode = setting === "preserve" ? (hasBreak ? "always" : "never")
        : setting === "auto" && hasBreak ? "always"
        : setting;
    } else if (kind === "ParameterList") {
      mode = this.wrapMode(this.style.wrap.parameters, hasBreak);
    } else if (kind === "Parenthesized") {
      mode = this.logicalMode(interior);
    }

    const aligned = this.alignCollectionItems(items, kind);
    const printedItems = aligned ?? items.map((itemParts) =>
      group(this.printParts(itemParts, kind), this.logicalMode(itemParts)));

    const separated = [];
    for (let i = 0; i < printedItems.length; i += 1) {
      if (i > 0) {
        separated.push(text(","), this.style.spacing.comma === "compact" ? softline : line);
      }
      separated.push(printedItems[i]);
    }

    const padding = kind === "Collection" && this.style.spacing.brackets === "spaced" ? line : softline;
    const content = concat(padding, ...separated, trailingAllowed ? ifBreak(text(",")) : emptyText);
    const closing = trailingAllowed ? ifBreak(hardline, padding) : emptyText;
    return group(
      concat(headDoc, text(open.text), ifBreak(indent(content, 1), content), closing, text(close.text)),
      mode,
    );
  }
}

export { spaceText };
