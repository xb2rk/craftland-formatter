import assert from "node:assert/strict";
import test from "node:test";

import { lexWithOracle } from "../src/grammar/extension-oracle.mjs";
import { lexSource as lexSourceV1 } from "../src/syntax/lexer.mjs";
import { lexSource } from "../src-v2/lex/lexer.mjs";

const importLine = 'import "StdLibrary.fcc" as StdLibrary\n';

/** The pinned extension bundle is a development-only oracle (see src/grammar). */
function hasOracle() {
  try {
    lexWithOracle("graph Demo {}\n");
    return true;
  } catch {
    return false;
  }
}

test("lexes switch/case/default as syntax keywords, losslessly", () => {
  const source = "switch case default\n";
  const actual = lexSource(source);

  assert.deepEqual(actual.diagnostics, []);
  assert.equal(actual.tokens.map((token) => token.text).join(""), source);
  const syntax = actual.tokens.filter((token) => token.channel === "syntax");
  assert.deepEqual(syntax.map((token) => token.text), ["switch", "case", "default"]);
});

test("preserves comments and raw string bytes", () => {
  const source = "// hi\ngraph Demo { var s = `raw text` /* block */ }\n";
  const actual = lexSource(source);

  assert.equal(actual.tokens.map((token) => token.text).join(""), source);
  assert.ok(actual.tokens.some((token) => token.text === "// hi"));
  assert.ok(actual.tokens.some((token) => token.text === "`raw text`"));
  assert.ok(actual.tokens.some((token) => token.text === "/* block */"));
});

test("rejects a UTF-8 BOM with a typed diagnostic", () => {
  const actual = lexSource("\uFEFFgraph Demo {}\n");
  assert.ok(actual.diagnostics.length >= 1);
  assert.equal(actual.diagnostics[0].code, "unexpected-bom");
});

test("lexes Unicode identifiers as single tokens (oracle/GRAMMAR §2.7)", () => {
  const actual = lexSource("var café = 1\n");
  assert.deepEqual(actual.diagnostics, []);
  const ident = actual.tokens.find((token) => token.text === "café");
  assert.ok(ident, "café must be one token");
  assert.equal(ident.kind, "IDENTIFIER");
});

test("lexes imaginary literals as IMAGINARY_LIT (oracle/GRAMMAR §2.10)", () => {
  const actual = lexSource("var x = 3i\nvar y = 1.5i\n");
  assert.deepEqual(actual.diagnostics, []);
  const imaginary = actual.tokens.filter((token) => token.kind === "IMAGINARY_LIT");
  assert.deepEqual(imaginary.map((token) => token.text), ["3i", "1.5i"]);
});

test("reports hex floats as FLOAT_LIT like the 1.12.0 oracle", () => {
  const actual = lexSource("var x = 0x1.8p3\n");
  const token = actual.tokens.find((entry) => entry.text === "0x1.8p3");
  assert.ok(token);
  assert.equal(token.kind, "FLOAT_LIT");
});

test("rejects NBSP as an unexpected character (oracle rejects it too)", () => {
  const actual = lexSource("var  x = 1\n");
  assert.deepEqual(actual.diagnostics.map((d) => d.code), [
    "unexpected-character",
    "unexpected-character",
  ]);
});

test("matches the v1 lexer token-for-token on shared-behaviour samples", () => {
  const samples = [
    importLine + "graph Demo {\n  func Run() {\n    if true { return }\n  }\n}\n",
    "// c\ngraph /* mid */ Demo {\n  var s = `raw` var t = \"x\\n\" var c = #FF00AA\n" +
      "  var n = 0xFF var b = 0b1010 var o = 0o17 var d = 017 var f = 1.5e-3 var u = 1_000\n" +
      "  x <<= 2 y >>= 1 z := 3 a++ b--\n}\n",
    "var x = 'a'\nvar y = \"unterminated\n",
    "/* open",
    "\uFEFFgraph Demo {}\n",
  ];
  for (const source of samples) {
    const expected = lexSourceV1(source);
    const actual = lexSource(source);
    assert.deepEqual(actual.tokens, expected.tokens, "tokens for " + JSON.stringify(source.slice(0, 40)));
    assert.deepEqual(actual.diagnostics, expected.diagnostics, "diagnostics for " + JSON.stringify(source.slice(0, 40)));
  }
});

test("syntax token boundaries match the 1.12.0 oracle", (t) => {
  if (!hasOracle()) {
    t.skip("Craftland extension bundle not available (headless environment)");
    return;
  }

  const samples = [
    importLine + "graph Demo {}\n",
    importLine +
      "graph Demo {\n  func Run() {\n    switch 1 {\n    case 1:\n      return\n    default:\n      return\n    }\n  }\n}\n",
    "var café = 1\n",
    "var x = 3i\nvar y = 0x1.8p3\n",
  ];

  for (const source of samples) {
    const actual = lexSource(source);
    const expected = lexWithOracle(source);

    assert.deepEqual(actual.diagnostics, [], JSON.stringify(actual.diagnostics));
    const syntax = actual.tokens
      .filter((token) => token.channel === "syntax")
      .map(({ kind, text, start, end }) => ({ kind, text, start, end }));
    const oracleSyntax = expected.tokens
      .filter((token) => token.channel === 0 && token.type !== -1 && token.name !== "EOS")
      .map(({ name: kind, text, start, end }) => ({ kind, text, start, end }));

    assert.equal(syntax.length, oracleSyntax.length, "token count");
    for (let index = 0; index < syntax.length; index += 1) {
      assert.deepEqual(syntax[index], oracleSyntax[index], "token " + index);
    }
  }
});
