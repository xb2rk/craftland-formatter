import assert from "node:assert/strict";
import test from "node:test";

import { formatSource, lexSource, parseSource } from "../src/index.mjs";

test("lexer compat: accepts raw newline inside normal quoted string (matches official parser)", () => {
  const source = "import \"StdLibrary.fcc\" as StdLibrary\n\ngraph T {\n  func F() {\n    var s = \"hello\nworld\"\n  }\n}\n";
  const lexed = lexSource(source);
  assert.equal(lexed.diagnostics.length, 0);
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
  const formatted = formatSource(source, "fcg");
  assert.notEqual(formatted.output, null);
  assert.deepEqual(formatSource(formatted.output, "fcg").output, formatted.output);
});

test("lexer compat: unterminated quoted string at EOF is still an error", () => {
  const source = "import \"StdLibrary.fcc\" as StdLibrary\n\ngraph T {\n  func F() {\n    var s = \"hello\n";
  const lexed = lexSource(source);
  assert.ok(lexed.diagnostics.some((d) => d.message.includes("Unterminated quoted literal")));
});
