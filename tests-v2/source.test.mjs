import assert from "node:assert/strict";
import test from "node:test";

import { SourceText, createSourceText } from "../src-v2/core/source.mjs";

test("maps offsets across LF, CRLF and lone CR line breaks", () => {
  const text = createSourceText("ab\ncd\r\nef\rg\n");
  assert.equal(text.lineCount, 5);
  assert.deepEqual(text.offsetToLineCol(0), { line: 1, column: 1 });
  assert.deepEqual(text.offsetToLineCol(3), { line: 2, column: 1 });
  assert.deepEqual(text.offsetToLineCol(4), { line: 2, column: 2 });
  assert.deepEqual(text.offsetToLineCol(7), { line: 3, column: 1 });
  assert.deepEqual(text.offsetToLineCol(10), { line: 4, column: 1 });
  assert.deepEqual(text.offsetToLineCol(12), { line: 5, column: 1 });
});

test("clamps out-of-range offsets and columns", () => {
  const text = createSourceText("ab\ncd");
  assert.deepEqual(text.offsetToLineCol(999), { line: 2, column: 3 });
  assert.deepEqual(text.offsetToLineCol(-5), { line: 1, column: 1 });
  assert.equal(text.lineColToOffset(2, 99), 5);
  assert.equal(text.lineColToOffset(99, 1), 3);
});

test("round-trips offsets at content boundaries", () => {
  const text = createSourceText("ab\ncd\r\nef\rg\n");
  for (const offset of [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 12]) {
    const { line, column } = text.offsetToLineCol(offset);
    assert.equal(text.lineColToOffset(line, column), offset, "offset " + offset);
  }
});

test("counts columns in UTF-16 code units like VSCode positions", () => {
  const text = createSourceText("a😀b\n");
  assert.equal(text.length, 5);
  assert.deepEqual(text.offsetToLineCol(3), { line: 1, column: 4 });
  assert.equal(text.lineColToOffset(1, 4), 3);
});

test("rejects invalid construction and line numbers", () => {
  assert.throws(() => createSourceText(1), TypeError);
  assert.throws(() => new SourceText(null), TypeError);
  const text = createSourceText("x");
  assert.throws(() => text.lineStart(0), RangeError);
  assert.throws(() => text.lineStart(2), RangeError);
});
