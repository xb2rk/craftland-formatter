/**
 * @fileoverview `formatSource` facade: parse → pragmas → import organize
 * → print → render → self-check (reparse + token identity).
 *
 * Safety contract: a malformed input, an unmatched pragma, or output
 * that fails to reparse / changes the protected token stream yields
 * `output: null` with diagnostics — never partial output.
 */

import { CR, LF, endsWithLineBreak } from "../core/chars.mjs";
import { lexSource } from "../lex/lexer.mjs";
import { parseSource } from "../syntax/parser.mjs";
import { createSourceText } from "../core/source.mjs";
import { render } from "./doc.mjs";
import { PrinterContext } from "./core.mjs";
import { adaptOptions } from "./style.mjs";
import { collectPragmas } from "./pragmas.mjs";
import { organizeImports } from "./imports.mjs";

/**
 * @param {string} source
 * @param {"fcg" | "fcc"} kind
 * @param {Record<string, unknown>} [options]
 * @returns {{ output: string | null, diagnostics: object[] }}
 */
export function formatSource(source, kind, options = {}) {
  const style = adaptOptions(options, source);
  let currentSource = source;
  let lexed = lexSource(currentSource);
  let parsed = parseSource(currentSource, kind, { lexed });
  if (!parsed.tree) return { output: null, diagnostics: parsed.diagnostics };

  let tokens = lexed.tokens;
  let pragmas = collectPragmas(currentSource, tokens, parsed.tree);
  if (pragmas.diagnostics.length > 0) return { output: null, diagnostics: pragmas.diagnostics };

  if (style.imports.sort) {
    const organized = organizeImports(currentSource, tokens, parsed.tree, pragmas.ranges, style.eol);
    if (organized !== currentSource) {
      currentSource = organized;
      lexed = lexSource(currentSource);
      parsed = parseSource(currentSource, kind, { lexed });
      if (!parsed.tree) return { output: null, diagnostics: parsed.diagnostics };
      tokens = lexed.tokens;
      pragmas = collectPragmas(currentSource, tokens, parsed.tree);
      if (pragmas.diagnostics.length > 0) return { output: null, diagnostics: pragmas.diagnostics };
    }
  }

  const printer = new PrinterContext({
    source: currentSource,
    tokens,
    style,
    ignored: pragmas.ranges,
  });
  const rendered = render(printer.printNode(parsed.tree), {
    printWidth: style.printWidth,
    indentUnit: style.indentUnit,
    eol: style.eol,
  });
  const output = style.finalNewline && !endsWithLineBreak(rendered)
    ? rendered + style.eol
    : rendered;

  if (output === currentSource) return { output, diagnostics: [] };

  const outLexed = lexSource(output);
  const reparsed = outLexed.diagnostics.length === 0 ? parseSource(output, kind, { lexed: outLexed }) : null;
  if (!reparsed?.tree) {
    const bad = outLexed.diagnostics[0] ?? reparsed?.diagnostics[0];
    return {
      output: null,
      diagnostics: [{
        phase: "printer",
        code: "formatted-source-invalid",
        message: "Formatted output did not reparse: " + (bad?.message ?? "unknown error"),
        start: bad?.start ?? 0,
        end: bad?.end ?? 0,
        line: bad?.line ?? 1,
        column: bad?.column ?? 0,
      }],
    };
  }

  // Token-identity self-check (skipped only when canonical headers strip parens).
  if (style.syntax.canonicalHeaders !== "canonical") {
    const before = stableTokens(tokens);
    const after = stableTokens(outLexed.tokens);
    const mismatch = before.findIndex((token, i) =>
      !after[i] || token.kind !== after[i].kind || token.text !== after[i].text);
    if (mismatch >= 0 || before.length !== after.length) {
      const actual = after[mismatch];
      return {
        output: null,
        diagnostics: [{
          phase: "printer",
          code: "protected-token-changed",
          message: "Formatting changed token " + mismatch + ".",
          start: actual?.start ?? 0,
          end: actual?.end ?? 0,
          line: actual?.line ?? 1,
          column: actual?.column ?? 0,
        }],
      };
    }
  }

  return { output, diagnostics: [] };
}

/**
 * Syntax tokens with layout-only trailing commas removed: the printer
 * adds/removes exactly those commas per the §12.5 contract, so they must
 * not count as protected-token changes. Every other token must survive.
 * @param {readonly import("../lex/tokens.mjs").Token[]} tokens
 */
function stableTokens(tokens) {
  const syntax = tokens.filter((token) => token.channel === "syntax");
  return syntax
    .filter((token, index) => {
      const next = syntax[index + 1];
      return !(token.text === "," && (next?.text === ")" || next?.text === "}"));
    })
    .map((token) => ({ kind: token.kind, text: token.text, start: token.start, end: token.end, line: token.line, column: token.column }));
}

/**
 * Core range formatting: format the whole document, then return the
 * single changed line-hunk when it overlaps the requested range.
 * The VSCode host applies the returned edits; expansion beyond the
 * range is limited to contiguous changed lines (prefix/suffix diff).
 * @param {string} source
 * @param {"fcg" | "fcc"} kind
 * @param {{ start: number, end: number }} range UTF-16 offsets.
 * @param {Record<string, unknown>} [options]
 * @returns {{ edits: { start: number, end: number, newText: string }[], diagnostics: object[] }}
 */
export function computeRangeEdits(source, kind, range, options = {}) {
  const formatted = formatSource(source, kind, options);
  if (formatted.output === null) return { edits: [], diagnostics: formatted.diagnostics };
  if (formatted.output === source) return { edits: [], diagnostics: [] };

  const style = adaptOptions(options, source);
  const sourceText = createSourceText(source);
  const originalLines = splitLines(source);
  const formattedLines = splitLines(formatted.output, style.eol);

  let first = 0;
  while (first < originalLines.length && first < formattedLines.length &&
         originalLines[first].text === formattedLines[first].text) {
    first += 1;
  }
  let lastOriginal = originalLines.length - 1;
  let lastFormatted = formattedLines.length - 1;
  while (lastOriginal >= first && lastFormatted >= first &&
         originalLines[lastOriginal].text === formattedLines[lastFormatted].text) {
    lastOriginal -= 1;
    lastFormatted -= 1;
  }
  if (lastOriginal < first) return { edits: [], diagnostics: [] };

  const start = originalLines[first].start;
  const end = lastOriginal + 1 < originalLines.length
    ? originalLines[lastOriginal + 1].start
    : source.length;
  if (end < range.start || start > range.end) return { edits: [], diagnostics: [] };

  let newText = formattedLines.slice(first, lastFormatted + 1).map((l) => l.text).join(style.eol);
  if (lastFormatted >= first) {
    if (end < source.length) {
      newText += style.eol;
    } else if (endsWithLineBreak(formatted.output)) {
      newText += style.eol;
    }
  }
  void sourceText;
  return { edits: [{ start, end, newText }], diagnostics: [] };
}

/**
 * Split into lines keeping offsets; `text` excludes the line break.
 * @param {string} source @param {string} [_eol]
 * @returns {{ start: number, text: string }[]}
 */
function splitLines(source) {
  const lines = [];
  let start = 0;
  for (let i = 0; i <= source.length; i += 1) {
    if (i === source.length || source[i] === LF || source[i] === CR) {
      lines.push({ start, text: source.slice(start, i) });
      if (source[i] === CR && source[i + 1] === LF) i += 1;
      start = i + 1;
      if (i >= source.length) break;
    }
  }
  // Drop the phantom final empty line when source ends with a break.
  if (lines.length > 1 && lines.at(-1).text === "" && lines.at(-1).start === source.length) {
    lines.pop();
  }
  return lines;
}
