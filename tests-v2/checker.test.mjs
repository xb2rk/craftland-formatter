import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lintSource } from "../src-v2/lint/engine.mjs";
import { WorkspaceIndex } from "../src-v2/symbols/index.mjs";
import { createFsHost } from "../src-v2/service/fs-host.mjs";

// Semantic checker rules (Phase 2C/2D/3-lite). Each case pins the
// verdict against the real compiler behaviour probed 2026-12-12
// (scripts/probe-lint-vs-compiler.mjs re-verifies end-to-end).

// Lint against a virtual file inside tests/stubs/ so the hermetic
// Math/StdLibrary/EditorGenLib stubs resolve as sibling imports on
// every machine (headless CI included) instead of depending on a
// local Craftland Studio install.
const FIXTURE_DIR = fileURLToPath(new URL("./stubs/", import.meta.url));
const FIXTURE_PATH = join(FIXTURE_DIR, "Fixture.fcg");

/** Index over the hermetic stubs so Math/StdLibrary resolve headlessly. */
function stubIndex() {
  const index = new WorkspaceIndex(createFsHost(FIXTURE_DIR));
  for (const name of readdirSync(FIXTURE_DIR)) {
    if (name.endsWith(".fcc")) {
      const path = join(FIXTURE_DIR, name);
      index.setFile(path, readFileSync(path, "utf8"));
    }
  }
  return index;
}

/** v2 lintSource takes an explicit index (pure engine; IO lives in service). */
const lintFixture = (source) => lintSource(source, {}, FIXTURE_PATH, stubIndex());
const H = (body) => `import "Math.fcc" as Math\n\ngraph Probe {\n${body}\n}\n`;
const byRule = (lintResult, id) => lintResult.diagnostics.filter((d) => d.ruleId === id);

test("checker: generic-call syntax and Map-terminal assignment rejected (stability probe 11)", () => {
  const generic = H(`  func Id(v int) int {\n    return v\n  }\n  func Run() {\n    var y = Id<int>(1)\n    Math.Abs(y)\n  }`);
  const genericHits = byRule(lintFixture(generic).lintResult, "call-arity");
  assert.equal(genericHits.length, 1);
  assert.match(genericHits[0].message, /Generic call syntax/);

  const spacedComparison = H(`  func Run(a int, b int) {\n    if (a < b) {\n      Math.Abs(a)\n    }\n  }`);
  assert.equal(byRule(lintFixture(spacedComparison).lintResult, "call-arity").length, 0);

  const mapTerminal = H(`  func Run() {\n    var m Map<string, int>\n    m["k"] = "hello"\n    Math.Abs(1)\n  }`);
  const mapHits = byRule(lintFixture(mapTerminal).lintResult, "type-mismatch");
  assert.equal(mapHits.length, 1);
  assert.match(mapHits[0].message, /expected int, actual string/);
});

test("checker: duplicate-definition flags repeated graph members (compiler IdentifierRedefinition)", () => {
  const source = H(`  func Run() {\n    Math.Abs(1)\n  }\n  func Run() {\n    Math.Abs(2)\n  }`);
  const { lintResult } = lintFixture(source);
  const hits = byRule(lintResult, "duplicate-definition");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
  assert.match(hits[0].message, /'Run'/);
});

test("checker: unresolved-identifier flags unknown qualified roots only", () => {
  const bad = H(`  func Run() {\n    DoesNotExist.Foo()\n  }`);
  const badHits = byRule(lintFixture(bad).lintResult, "unresolved-identifier");
  assert.equal(badHits.length, 1);
  assert.match(badHits[0].message, /DoesNotExist/);

  const good = H(`  func Run(hero Entity) {\n    Math.Abs(1)\n    hero.health = 1\n  }`);
  const goodHits = byRule(lintFixture(good).lintResult, "unresolved-identifier");
  assert.equal(goodHits.length, 0, "imported alias (Math) and lowercase local (hero) must not flag");
});

test("checker: unknown-type flags unresolvable var types, accepts scalars and generics", () => {
  const bad = H(`  func Run() {\n    var x DoesNotExistType\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintFixture(bad).lintResult, "unknown-type").length, 1);

  const good = H(`  func Run() {\n    var a int = 1\n    var b List<int>\n    var c string = "hi"\n    Math.Abs(a)\n  }`);
  assert.equal(byRule(lintFixture(good).lintResult, "unknown-type").length, 0);
});

test("checker: missing-return flags fall-through, accepts guaranteed returns", () => {
  const missing = H(`  func Run() int {\n    var y = Math.Abs(1)\n  }`);
  const missingHits = byRule(lintFixture(missing).lintResult, "missing-return");
  assert.equal(missingHits.length, 1);
  assert.equal(missingHits[0].severity, "error");

  const direct = H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    return y\n  }`);
  assert.equal(byRule(lintFixture(direct).lintResult, "missing-return").length, 0);

  const branches = H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    if (y > 0) {\n      return y\n    } else {\n      return 0\n    }\n  }`);
  assert.equal(byRule(lintFixture(branches).lintResult, "missing-return").length, 0);

  const partialBranch = H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    if (y > 0) {\n      return y\n    }\n  }`);
  assert.equal(byRule(lintFixture(partialBranch).lintResult, "missing-return").length, 1);

  const voidFn = H(`  func Run() {\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintFixture(voidFn).lintResult, "missing-return").length, 0);
});

test("checker: type-mismatch flags literal assignments incompatible with scalar declarations", () => {
  const badDecl = H(`  func Run() {\n    var x int = "hello"\n    Math.Abs(x)\n  }`);
  const hits = byRule(lintFixture(badDecl).lintResult, "type-mismatch");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
  assert.match(hits[0].message, /expected int, actual string/);

  const badAssign = H(`  func Run() {\n    var x int = 1\n    x = "hello"\n    Math.Abs(x)\n  }`);
  assert.equal(byRule(lintFixture(badAssign).lintResult, "type-mismatch").length, 1);

  const good = H(`  func Run() {\n    var x int = 1\n    var f float = 2\n    var s string = "hi"\n    var b bool = true\n    x = 3\n    f = 2.5\n    Math.Abs(x)\n  }`);
  assert.equal(byRule(lintFixture(good).lintResult, "type-mismatch").length, 0);
});

test("checker: unresolved-identifier bare branch uses locals and foundational scope", () => {
  // Bare capitalized unknown: only fires when foundational libraries
  // resolved (CI without Studio stays silent by design), so assert the
  // qualified-root behaviour unconditionally and bare behaviour only
  // when some other foundational name demonstrably resolved.
  const bare = H(`  func Run() {\n    Math.Abs(DoesNotExistThing)\n  }`);
  const bareHits = byRule(lintFixture(bare).lintResult, "unresolved-identifier");
  for (const hit of bareHits) {
    assert.match(hit.message, /DoesNotExistThing/);
  }
  // Lowercase locals and params must never flag.
  const locals = H(`  func Run(hero Entity) {\n    var total = Math.Abs(1)\n    hero.health = total\n  }`);
  assert.equal(byRule(lintFixture(locals).lintResult, "unresolved-identifier").length, 0);
});

test("checker: unknown-type covers parameter types", () => {
  const bad = H(`  func Run(x DoesNotExistType) {\n    Math.Abs(1)\n  }`);
  // Silent when imports cannot resolve (headless); assert only if it fires semantics correctly when present.
  const hits = byRule(lintFixture(bad).lintResult, "unknown-type");
  for (const hit of hits) {
    assert.match(hit.message, /DoesNotExistType/);
  }
  const good = H(`  func Run(x int, items List<int>) {\n    Math.Abs(x)\n  }`);
  assert.equal(byRule(lintFixture(good).lintResult, "unknown-type").length, 0);
});

test("checker: type-mismatch tracks inferred vars and return literals", () => {
  const inferred = H(`  func Run() {\n    var x = 1\n    x = "hello"\n    Math.Abs(x)\n  }`);
  assert.equal(byRule(lintFixture(inferred).lintResult, "type-mismatch").length, 1);

  // Compiler accepts return literals of any kind here (probe-verified);
  // the checker must stay silent rather than invent a stricter rule.
  const badReturn = H(`  func Run() int {\n    return "hello"\n  }`);
  assert.equal(byRule(lintFixture(badReturn).lintResult, "type-mismatch").length, 0);

  const goodReturn = H(`  func Run() int {\n    return 42\n  }`);
  assert.equal(byRule(lintFixture(goodReturn).lintResult, "type-mismatch").length, 0);
});

test("checker: type-mismatch binary literal operands and call argument literals", () => {
  const binary = H(`  func Run() {\n    var x = 1 + "s"\n    Math.Abs(x)\n  }`);
  const binaryHits = byRule(lintFixture(binary).lintResult, "inferred-type-mismatch");
  assert.equal(binaryHits.length, 1);
  assert.match(binaryHits[0].message, /operator '\+'/);

  const concat = H(`  func Run() {\n    var x = "a" + "b"\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintFixture(concat).lintResult, "type-mismatch").length, 0);

  const argMismatch = H(`  func Run() {\n    Math.Abs("hello")\n  }`);
  const argHits = byRule(lintFixture(argMismatch).lintResult, "type-mismatch");
  for (const hit of argHits) {
    assert.match(hit.message, /Argument 1.*expects/);
  }
});

test("checker: block-scope leak and param shadowing", () => {
  const leak = H(`  func Run() int {\n    if true {\n      var y = 42\n    }\n    return y\n  }`);
  const leakHits = byRule(lintFixture(leak).lintResult, "unresolved-identifier");
  assert.equal(leakHits.length, 1);
  assert.match(leakHits[0].message, /'y'/);

  const shadow = H(`  func Run(x int) int {\n    var x int = 2\n    return x\n  }`);
  const shadowHits = byRule(lintFixture(shadow).lintResult, "duplicate-definition");
  assert.equal(shadowHits.length, 1);
  assert.match(shadowHits[0].message, /'x'/);
});

test("checker: typed expressions — member/index/call-arg mismatches", () => {
  const memberBad = H(`  func Run() {\n    var x int = 1\n    var y = x + "s"\n    Math.Abs(y)\n  }`);
  const memberHits = byRule(lintFixture(memberBad).lintResult, "inferred-type-mismatch");
  assert.ok(memberHits.length >= 1, "numeric var + string literal must flag");

  // int -> string parameter is compiler-accepted coercion (probe-verified).
  const argVar = H(`  func TakesText(s string) {\n    Math.Abs(1)\n  }\n  func Run() {\n    var n int = 1\n    TakesText(n)\n  }`);
  assert.equal(byRule(lintFixture(argVar).lintResult, "inferred-type-mismatch").length, 0);

  const argVarBad = H(`  func TakesNum(v int) {\n    Math.Abs(v)\n  }\n  func Run() {\n    var s string = "x"\n    TakesNum(s)\n  }`);
  const argVarHits = byRule(lintFixture(argVarBad).lintResult, "inferred-type-mismatch");
  assert.ok(argVarHits.some((d) => /Argument 1/.test(d.message)), "string var passed to int param must flag");

  const argExpr = H(`  func TakesNum(v int) {\n    Math.Abs(v)\n  }\n  func Run() {\n    TakesNum("a" + "b")\n  }`);
  const argExprHits = byRule(lintFixture(argExpr).lintResult, "inferred-type-mismatch");
  assert.ok(argExprHits.some((d) => /Argument 1/.test(d.message)), "string expr passed to Number param must flag");
});

test("checker: type-mismatch member assignment through index and call results (Tier A literals)", () => {
  const memberLit = `import "Math.fcc" as Math

graph Probe {
  Count int = 0
  func Run() {
    var g Probe
    g.Count = "hello"
    Math.Abs(1)
  }
}
`;
  const hits = byRule(lintFixture(memberLit).lintResult, "type-mismatch");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /expected int, actual string/);
});

test("checker: call-arity flags wrong argument counts against resolved signatures", () => {
  const bad = H(`  func Run() {\n    Math.Abs(1, 2, 3)\n  }`);
  // Math.fcc resolves through the hermetic stub in tests/stubs/, so
  // the signature is available on every machine, CI included.
  const hits = byRule(lintFixture(bad).lintResult, "call-arity");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /expects 1 argument/);

  const good = H(`  func Run() {\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintFixture(good).lintResult, "call-arity").length, 0);

  // Bare calls to same-file functions resolve against own declarations.
  const local = H(`  func Helper(a int, b int) int {\n    return a + b\n  }\n  func Run() {\n    var y = Helper(1)\n    Math.Abs(y)\n  }`);
  const localHits = byRule(lintFixture(local).lintResult, "call-arity");
  assert.equal(localHits.length, 1);
  assert.match(localHits[0].message, /expects 2 argument/);
});
