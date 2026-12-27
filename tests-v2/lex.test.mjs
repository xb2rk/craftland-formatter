import assert from "node:assert/strict";
import test from "node:test";

import { lexWithOracle } from "../src/grammar/extension-oracle.mjs";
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

test("syntax token boundaries match the 1.12.0 oracle", (t) => {
  if (!hasOracle()) {
    t.skip("Craftland extension bundle not available (headless environment)");
    return;
  }

  const samples = [
    importLine + "graph Demo {}\n",
    importLine +
      "graph Demo {\n  func Run() {\n    switch 1 {\n    case 1:\n      return\n    default:\n      return\n    }\n  }\n}\n",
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
