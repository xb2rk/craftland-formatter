import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { parseWithOracle } from "../scripts/lib/extension-oracle.mjs";
import { parseSource, parseTolerantSource } from "../src/syntax/parser.mjs";

const importLine = 'import "StdLibrary.fcc" as StdLibrary\n';
const graphWith = (body) =>
  importLine + "graph Demo {\n  func Run() {\n    " + body + "\n  }\n}\n";
const memberWith = (member) => importLine + "graph Demo {\n  " + member + "\n}\n";

function accepted(source, kind = "fcg") {
  const result = parseSource(source, kind);
  return result.tree !== null && result.diagnostics.length === 0;
}

function codes(source, kind = "fcg") {
  return parseSource(source, kind).diagnostics.map((d) => d.code);
}

function hasOracle() {
  try {
    parseWithOracle("graph Demo {}\n", "fcg");
    return true;
  } catch {
    return false;
  }
}

test("parses a graph with fields, functions and events", () => {
  const source = memberWith(
    "_KEY string = \"k\"\n  func Run() {}\n  event DidFinish() {}",
  );
  const result = parseSource(source, "fcg");
  assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  assert.equal(result.tree.kind, "File");
  const graph = result.tree.children.find((n) => n.kind === "Graph");
  assert.ok(graph);
  const block = graph.children.find((n) => n.kind === "GraphBlock");
  assert.deepEqual(
    block.children.map((n) => n.kind),
    ["Field", "Function", "EventListener"],
  );
});

test("parses header declarations (.fcc forms)", () => {
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    "define MyType: int",
    "define Cb: func(x int) bool",
    "alias NumberLike = int | float",
    "[element int] enum ScoreType { None = 0, Bad = -1 }",
    "tuple SpawnInfo { position Vector3 = Vector3{0, 0, 0} }",
    "component Monster { HP int [readonly] HostTeam entity<Player> }",
    "declare static graph Api { func Run() }",
    "",
  ].join("\n");
  const result = parseSource(source, "fcc");
  assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  const kinds = result.tree.children.map((n) => n.kind);
  for (const expected of ["TypeDefine", "FuncPointDefine", "AliasDefine", "Enum", "Tuple", "Component", "Graph"]) {
    assert.ok(kinds.includes(expected), "missing " + expected + " in " + kinds.join(","));
  }
});

test("function default parameters accept every basicLit form", () => {
  const header = (params) => `func F(${params}) int\n`;
  const ok = [
    "a int = 0",
    "a int = -1",
    "a string = \"x\"",
    "a bool = true",
    "a float = 1.5",
    "a int = nil",
    "a Color = #FF00AA",
    "a Vector3 = Vector3{1, 2, 3}",
    "a int = 0, b string = \"y\"",
    "out var a int",
  ];
  for (const params of ok) {
    const result = parseSource(header(params), "fcc");
    assert.deepEqual(result.diagnostics, [], params + ": " + JSON.stringify(result.diagnostics));
  }
});

test("function default parameters reject general expressions", () => {
  const result = parseSource("func F(a int = other)\n", "fcc");
  assert.equal(result.tree, null);
  assert.ok(result.diagnostics.some((d) => d.code === "expected-basic-literal-default"));
});

test("event parameters reject defaults and out var", () => {
  const withDefault = parseSource("event E(a int = 0)\n", "fcc");
  assert.ok(withDefault.diagnostics.some((d) => d.code === "unexpected-event-parameter-default"));
  const withOut = parseSource(memberWith("event E(out var a int) {}"), "fcg");
  assert.ok(withOut.diagnostics.some((d) => d.code === "unexpected-out-in-event-parameters"));
});

test("async functions must not declare a result type", () => {
  const bad = parseSource("async func F() int {}\n", "fcc");
  assert.ok(bad.diagnostics.some((d) => d.code === "async-result-not-allowed"));
  const good = parseSource("async func F(out var v int) {}\n", "fcg");
  // Top-level async func in an .fcg without a graph: our parser allows the
  // declaration shape; the diagnostic under test is only the result rule.
  assert.ok(!good.diagnostics.some((d) => d.code === "async-result-not-allowed"));
});

test("parses switch/case/default with bodies and nesting", () => {
  const source = graphWith(`switch value {
    case 1:
      Do()
    case 2:
      Do2()
      switch inner {
      case 9:
        Deep()
      default:
        Fallback()
      }
    default:
      DoDefault()
    }`);
  const result = parseSource(source, "fcg");
  assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
  const text = JSON.stringify(result.tree);
  assert.ok(text.includes("SwitchStatement"));
  assert.ok(text.includes("SwitchClause"));
});

test("struct literals require named fields; LocString requires key + args block (oracle)", () => {
  assert.equal(accepted(graphWith("var v = SpawnInfo{position = Vector3{0, 0, 0}}")), true);
  assert.equal(accepted(graphWith("var v = SpawnInfo{}")), true);
  assert.equal(accepted(graphWith('var v = LocString{"k", {1}}')), true);
  assert.equal(accepted(graphWith("var v = List<int>{1}")), true);
  const positional = codes(graphWith("var v = SpawnInfo{1, 2}"));
  assert.ok(positional.includes("expected-struct-field"), positional.join(","));
  const nested = codes(graphWith("var v = Outer{a = Inner{1, 2}}"));
  assert.ok(nested.includes("expected-struct-field"), nested.join(","));
  const mixed = codes(graphWith("var v = SpawnInfo{x = 1, 2}"));
  assert.ok(mixed.includes("expected-struct-field"), mixed.join(","));
  const colorComposite = codes(graphWith("var v = Color{1, 2, 3}"));
  assert.ok(colorComposite.includes("expected-struct-field"), colorComposite.join(","));
  const locstring = codes(graphWith('var v = LocString{"KEY"}'));
  assert.ok(locstring.includes("invalid-localized-string"), locstring.join(","));
});

test("switch rejects a missing colon and clauses outside a switch", () => {
  const missingColon = graphWith("switch 1 {\n    case 1\n      Do()\n    }");
  assert.ok(codes(missingColon).includes("expected-switch-colon"));
  const stray = graphWith("case 1:");
  assert.ok(codes(stray).includes("unexpected-switch-clause"));
  const noBlock = graphWith("switch 1");
  assert.ok(codes(noBlock).includes("expected-switch-block"));
});

test("generic cast at line end does not swallow the next statement (regression)", () => {
  const source = graphWith("var entries List<GrantEntry> = List.New(0, 2) as List<GrantEntry>\n    for i = 0, 2, 1 {\n      Use(i)\n    }");
  const result = parseSource(source, "fcg");
  assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
});

test("a statement starting with a comma fails instead of spinning", () => {
  const result = parseSource(graphWith(", oops"), "fcg");
  assert.equal(result.tree, null);
  assert.ok(result.diagnostics.length >= 1);
});

test("assignment in an if/while condition is rejected, struct literals are not", () => {
  assert.ok(codes(graphWith("if x = 1 {}")).includes("assignment-in-condition"));
  assert.ok(codes(graphWith("while x := 1 {}")).includes("assignment-in-condition"));
  assert.equal(accepted(graphWith("if SpawnInfo{x = 1}.x == 1 {}")), true);
});

test("local declarations: typed, untyped, anonymous-function initializer", () => {
  assert.equal(accepted(graphWith("var a int = 1")), true);
  assert.equal(accepted(graphWith("var b = Vector3{0, 0, 0}")), true);
  assert.equal(accepted(graphWith("var cb = func(x int) int { return x }")), true);
  assert.equal(accepted(graphWith("var c List<int>")), true);
});

test("control flow: if/else chain, for forms, while", () => {
  assert.equal(accepted(graphWith("if a { X() } else if b { Y() } else { Z() }")), true);
  assert.equal(accepted(graphWith("for i = 0, 10, 1 { X(i) }")), true);
  assert.equal(accepted(graphWith("for k, v in items { X(k) }")), true);
  assert.equal(accepted(graphWith("for (k, v in items) { X(k) }")), true);
  assert.equal(accepted(graphWith("while true { break }")), true);
});

test("orphan else and stray closing brace produce diagnostics, not crashes", () => {
  assert.ok(codes(graphWith("else {}")).includes("orphan-else"));
  const stray = parseSource(importLine + "graph Demo {}\n}\n", "fcg");
  assert.ok(stray.diagnostics.length >= 1);
});

test("strict mode returns no tree on malformed input; tolerant mode returns a partial tree", () => {
  const broken = importLine + "graph Demo {\n  func Run() {\n    var x =\n";
  const strict = parseSource(broken, "fcg");
  assert.equal(strict.tree, null);
  assert.ok(strict.diagnostics.length >= 1);
  const tolerant = parseTolerantSource(broken, "fcg");
  assert.ok(tolerant.tree !== null);
  assert.ok(tolerant.diagnostics.length >= 1);
});

test("accept/reject agrees with the 1.12.0 oracle on targeted samples", (t) => {
  if (!hasOracle()) {
    t.skip("Craftland extension bundle not available (headless environment)");
    return;
  }
  const samples = [
    ["graph empty", importLine + "graph Demo {}\n", "fcg"],
    ["switch empty", graphWith("switch 1 {}"), "fcg"],
    ["switch clauses", graphWith("switch v {\n    case 1:\n      A()\n    default:\n      B()\n    }"), "fcg"],
    ["switch missing colon", graphWith("switch 1 {\n    case 1\n      A()\n    }"), "fcg"],
    ["default param", "func F(a int = 255) int\n", "fcc"],
    ["default param expr", "func F(a int = other) int\n", "fcc"],
    ["header func point", "define Cb: func(x int) bool\n", "fcc"],
    ["paren expr stmt", graphWith("(a + b)"), "fcg"],
    ["unterminated block", importLine + "graph Demo {\n  func Run() {\n", "fcg"],
    ["generic nested", graphWith("var x List<List<int>> = nil"), "fcg"],
    ["anon func assign", graphWith("callback = func() {}"), "fcg"],
  ];
  for (const [name, source, kind] of samples) {
    const oracle = parseWithOracle(source, kind);
    const mine = accepted(source, kind);
    assert.equal(mine, oracle.accepted, name + " oracle=" + oracle.accepted + " errors=" + JSON.stringify(oracle.errors));
  }
});

test("adversarial parser battery: diagnostics, never crashes", () => {
  const nasty = [
    "",
    "graph",
    "graph Demo {",
    importLine + "graph Demo { func Run( }",
    graphWith("switch {"),
    graphWith("switch 1 { case: }"),
    graphWith("if ("),
    graphWith("var = "),
    graphWith("return return"),
    graphWith("a = = b"),
    graphWith("for {"),
    graphWith("x["),
    graphWith("f("),
    "func () {}",
    "enum E {",
    "import",
    'import "X.fcc"',
    "tuple T { x }",
    "\uFEFFgraph Demo {}\n",
    "/* unterminated",
  ];
  for (const source of nasty) {
    let strict;
    let tolerant;
    assert.doesNotThrow(() => { strict = parseSource(source, "fcg"); }, JSON.stringify(source.slice(0, 40)));
    assert.doesNotThrow(() => { tolerant = parseTolerantSource(source, "fcg"); });
    assert.ok(tolerant.tree !== null || tolerant.diagnostics.length > 0);
    for (const result of [strict, tolerant]) {
      for (const d of result.diagnostics) {
        assert.ok(d.start >= 0 && d.start <= d.end && d.end <= source.length, "span in range");
        assert.ok(Number.isInteger(d.line) && d.line >= 1);
      }
    }
  }
});

test("invariant fuzz: mutated valid files never crash the parser", () => {
  let seed = 0x1234abcd;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const base = importLine +
    "graph Demo {\n  func Run(a int = 1) int {\n    switch a {\n    case 1:\n      return 1\n    default:\n      return 0\n    }\n  }\n}\n";
  const alphabet = "abcXYZ019 _\t\n\"'`#/*+-=<>!:;,(){}[].";
  for (let iteration = 0; iteration < 250; iteration += 1) {
    const mode = Math.floor(rand() * 3);
    const at = Math.floor(rand() * base.length);
    let mutated;
    if (mode === 0) mutated = base.slice(0, at) + base.slice(at + 1);
    else if (mode === 1) mutated = base.slice(0, at) + alphabet[Math.floor(rand() * alphabet.length)] + base.slice(at);
    else mutated = base.slice(0, at);
    let result;
    assert.doesNotThrow(() => { result = parseTolerantSource(mutated, "fcg"); });
    assert.ok(result.tree !== null);
    assert.equal(result.tree.kind, "File");
  }
});

function collectFcFiles(root) {
  const files = [];
  if (!root || !existsSync(root)) return files;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...collectFcFiles(path));
    else if (entry.isFile() && [".fcg", ".fcc"].includes(extname(entry.name).toLowerCase())) files.push(path);
  }
  return files.sort();
}

test("accepts the target corpus when a corpus directory is configured", (t) => {
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const candidates = [
    process.env.FC_FORMAT_CORPUS_DIR,
    process.env.FC_CORPUS_DIR,
    join(packageRoot, "..", "..", "Assets", "Scripts"),
    home ? join(home, ".vscode", "extensions", "craftlandstudio.ffugclanguage-" + JSON.parse(readFileSync(new URL("../grammar/baseline.json", import.meta.url), "utf8")).version, "library", "release") : null,
  ].filter(Boolean).map((p) => resolve(p));

  const files = [...new Set(candidates.flatMap(collectFcFiles))];
  if (files.length === 0) {
    t.skip("No FC corpus configured (set FC_FORMAT_CORPUS_DIR)");
    return;
  }

  const failures = [];
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    const kind = extname(path).slice(1).toLowerCase();
    const result = parseSource(source, kind);
    if (result.tree === null || result.diagnostics.length > 0) {
      const first = result.diagnostics[0];
      failures.push(path + ": " + (first ? first.code + " at line " + first.line : "no tree"));
    }
  }
  assert.deepEqual(failures, [], failures.slice(0, 10).join("\n"));
});
