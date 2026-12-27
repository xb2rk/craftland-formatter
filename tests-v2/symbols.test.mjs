import assert from "node:assert/strict";
import test from "node:test";

// Legacy differential oracle only (expires at Phase 8 cutover).
import { parseSource as parseV1 } from "../src/syntax/parser.mjs";
import { extractSymbols as extractV1 } from "../src/symbols/extractor.mjs";

import { lexSource } from "../src-v2/lex/lexer.mjs";
import { buildNameTable } from "../src-v2/resolve/scope.mjs";
import { createFileUnit } from "../src-v2/resolve/project.mjs";
import { formatDocComment, formatTokenSequence } from "../src-v2/resolve/tokens.mjs";
import {
  extractDeclarations,
  extractFoldingRanges,
  extractSymbols,
} from "../src-v2/symbols/extractor.mjs";

const unit = (source, kind = "fcg", path = "/proj/Demo.fcg") =>
  createFileUnit(kind === "fcc" ? path.replace(/\.fcg$/, ".fcc") : path, source);

const names = (symbols) => symbols.map((s) => [s.name, s.kind]);

test("formatDocComment strips markers and normalizes lines", () => {
  assert.equal(formatDocComment("// hello\n// world"), "hello\nworld");
  assert.equal(formatDocComment("/**\n * Doc line\n */"), "Doc line");
  assert.equal(formatDocComment(""), "");
});

test("formatTokenSequence glues generics and commas canonically", () => {
  const tokens = lexSource("entity < Player > , seedId int").tokens
    .filter((t) => t.channel === "syntax");
  assert.equal(formatTokenSequence(tokens), "entity<Player>, seedId int");
});

test("extractSymbols: graph with function, property and event listener (.fcg)", () => {
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    "graph Demo {",
    "  _KEY string = \"k\"",
    "  func Run(a int, b string) bool { return true }",
    "  event DidFinish(code int) {}",
    "}",
    "",
  ].join("\n");
  const symbols = extractSymbols(unit(source));
  assert.deepEqual(names(symbols), [["Demo", "Graph"]]);
  assert.deepEqual(names(symbols[0].children), [
    ["_KEY", "Property"],
    ["Run", "Function"],
    ["DidFinish", "EventListener"],
  ]);
  const fn = symbols[0].children[1];
  assert.equal(fn.detail, "(a int, b string) : bool");
  assert.deepEqual(fn.signature, { params: "a int, b string", returnType: "bool" });
  assert.equal(fn.parentName, "Demo");
  const prop = symbols[0].children[0];
  assert.equal(prop.detail, 'string = "k"');
});

test("extractSymbols: dotted event listener name is kept whole", () => {
  const source = 'import "StdLibrary.fcc" as StdLibrary\ngraph Demo {\n  event Host.Changed(code int) {}\n}\n';
  const symbols = extractSymbols(unit(source));
  assert.equal(symbols[0].children[0].name, "Host.Changed");
});

test("extractSymbols: header declarations (.fcc)", () => {
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    "define MyType: int",
    "alias Range = int | float",
    "enum Color { Red = 0, Blue = 2 }",
    "tuple SpawnInfo { position Vector3 yaw float }",
    "component Monster { HP int }",
    "func Clamp(score int) int",
    "event Ping(count int)",
    "declare static graph Api { func Run() }",
    "",
  ].join("\n");
  const symbols = extractSymbols(unit(source, "fcc"));
  assert.deepEqual(names(symbols), [
    ["MyType", "Define"],
    ["Range", "Alias"],
    ["Color", "Enum"],
    ["SpawnInfo", "Tuple"],
    ["Monster", "Component"],
    ["Clamp", "Function"],
    ["Ping", "EventListener"],
    ["Api", "Graph"],
  ]);
  assert.deepEqual(names(symbols[2].children), [["Red", "EnumMember"], ["Blue", "EnumMember"]]);
  assert.equal(symbols[2].children[0].detail, "= 0");
  assert.deepEqual(names(symbols[3].children), [["position", "Property"], ["yaw", "Property"]]);
  assert.equal(symbols[5].signature.returnType, "int");
});

test("buildNameTable flattens in document order and indexes by name", () => {
  const source = 'import "StdLibrary.fcc" as StdLibrary\ngraph Demo {\n  func Run() {}\n}\n';
  const decls = extractDeclarations(unit(source));
  const { byName, flat } = buildNameTable(decls);
  assert.deepEqual(flat.map((d) => d.name), ["Demo", "Run"]);
  assert.equal(byName.get("Run").length, 1);
  assert.equal(byName.get("Run")[0].symbolKind, "Function");
});

test("doc comments attach to the following declaration", () => {
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    "graph Demo {",
    "  /** Runs the demo. */",
    "  func Run() {}",
    "}",
    "",
  ].join("\n");
  const symbols = extractSymbols(unit(source));
  assert.equal(symbols[0].children[0].docComment, "Runs the demo.");
});

test("folding ranges cover imports, block comments and code blocks", () => {
  const source = [
    'import "A.fcc" as A',
    'import "B.fcc" as B',
    "/* multi",
    "   line */",
    "graph Demo {",
    "  func Run() {",
    "    Do()",
    "    Do2()",
    "  }",
    "}",
    "",
  ].join("\n");
  const ranges = extractFoldingRanges(unit(source));
  assert.ok(ranges.some((r) => r.kind === "imports"));
  assert.ok(ranges.some((r) => r.kind === "comment"));
  assert.ok(ranges.some((r) => r.startLine === 5 && r.endLine === 8), JSON.stringify(ranges));
});

/** Map symbol trees to comparable [name, kind, detail, children] tuples. */
function shape(symbols) {
  return symbols.map((s) => [s.name, s.kind, s.detail, shape(s.children ?? [])]);
}

test("differential: shapes match v1 extractor on shared-behaviour samples", () => {
  const samples = [
    ['import "StdLibrary.fcc" as StdLibrary\ngraph Demo {\n  _KEY string = "k"\n  func Run(a int) bool { return true }\n  event Done() {}\n}\n', "fcg"],
    ['import "StdLibrary.fcc" as StdLibrary\nenum Color { Red = 0 }\ntuple SpawnInfo { position Vector3 }\n', "fcc"],
  ];
  for (const [source, kind] of samples) {
    const v1 = extractV1(parseV1(source, kind).tree, kind);
    const filesPath = kind === "fcc" ? "/proj/Demo.fcc" : "/proj/Demo.fcg";
    const v2 = extractSymbols(createFileUnit(filesPath, source));
    assert.deepEqual(shape(v2), shape(v1), kind + " sample");
  }
});
