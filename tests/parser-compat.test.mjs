import assert from "node:assert/strict";
import test from "node:test";

import { formatSource, parseSource } from "../src/index.mjs";

test("parser compat: function type in as-cast expression", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

graph T {
  func GetLessFunc(self Map<string, object>) func(a object, b object) bool {
    return MapData.GetValue(self, "k") as func(a object, b object) bool
  }
}
`;
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
  const formatted = formatSource(source, "fcg");
  assert.notEqual(formatted.output, null);
  assert.deepEqual(formatSource(formatted.output, "fcg").output, formatted.output);
});

test("parser compat: optional trailing semicolon on graph fields", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

graph T {
  _CurPage int = 1;
  MAXCAPSELECT = 16
  _Name string;
}
`;
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
  const formatted = formatSource(source, "fcg");
  assert.notEqual(formatted.output, null);
});

test("parser compat: optional trailing semicolon on top-level event decl", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

event OnShowUI(isActive bool);
`;
  const parsed = parseSource(source, "fcc");
  assert.deepEqual(parsed.diagnostics, []);
});

test("parser compat: parenthesized cast lvalue assignment is allowed", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

graph T {
  func SetMainProtocol(protocolData object, value int) {
    (protocolData as List<object>)[0] = value
  }
}
`;
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
  const formatted = formatSource(source, "fcg");
  assert.notEqual(formatted.output, null);
});

test("parser compat: bare parenthesized expression statement still rejected", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

graph T {
  func F() {
    (a + b)
  }
}
`;
  const parsed = parseSource(source, "fcg");
  assert.equal(parsed.diagnostics[0]?.message, "Unexpected '(' at the start of a statement.");
});

test("parser compat: function type in generic type arguments (no body)", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

graph T {
  _Handlers_ = Map<int, func(subID int, message object)>{}
}
`;
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
  const formatted = formatSource(source, "fcg");
  assert.notEqual(formatted.output, null);
});

test("parser compat: optional trailing semicolon on import", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary;
import "./FishdexItem.fcg" as FishdexItem;

graph T {
  func F() {
    return 1
  }
}
`;
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
  const formatted = formatSource(source, "fcg");
  assert.notEqual(formatted.output, null);
});

test("parser compat: anonymous function literal still parsed as anon func", () => {
  const source = `import "StdLibrary.fcc" as StdLibrary

graph T {
  func F() {
    var f = func(x int) int {
      return x
    }
  }
}
`;
  const parsed = parseSource(source, "fcg");
  assert.deepEqual(parsed.diagnostics, []);
});
