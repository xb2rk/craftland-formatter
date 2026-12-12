import assert from "node:assert/strict";
import test from "node:test";
import { lintSource } from "../src/lint/engine.mjs";

// Semantic checker rules (Phase 2C/2D/3-lite). Each case pins the
// verdict against the real compiler behaviour probed 2026-12-12
// (scripts/probe-lint-vs-compiler.mjs re-verifies end-to-end).

const H = (body) => `import "Math.fcc" as Math\n\ngraph Probe {\n${body}\n}\n`;
const byRule = (lintResult, id) => lintResult.diagnostics.filter((d) => d.ruleId === id);

test("checker: duplicate-definition flags repeated graph members (compiler IdentifierRedefinition)", () => {
  const source = H(`  func Run() {\n    Math.Abs(1)\n  }\n  func Run() {\n    Math.Abs(2)\n  }`);
  const { lintResult } = lintSource(source, {}, "Fixture.fcg");
  const hits = byRule(lintResult, "duplicate-definition");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
  assert.match(hits[0].message, /'Run'/);
});

test("checker: unresolved-identifier flags unknown qualified roots only", () => {
  const bad = H(`  func Run() {\n    DoesNotExist.Foo()\n  }`);
  const badHits = byRule(lintSource(bad, {}, "Fixture.fcg").lintResult, "unresolved-identifier");
  assert.equal(badHits.length, 1);
  assert.match(badHits[0].message, /DoesNotExist/);

  const good = H(`  func Run(hero Entity) {\n    Math.Abs(1)\n    hero.health = 1\n  }`);
  const goodHits = byRule(lintSource(good, {}, "Fixture.fcg").lintResult, "unresolved-identifier");
  assert.equal(goodHits.length, 0, "imported alias (Math) and lowercase local (hero) must not flag");
});

test("checker: unknown-type flags unresolvable var types, accepts scalars and generics", () => {
  const bad = H(`  func Run() {\n    var x DoesNotExistType\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintSource(bad, {}, "Fixture.fcg").lintResult, "unknown-type").length, 1);

  const good = H(`  func Run() {\n    var a int = 1\n    var b List<int>\n    var c string = "hi"\n    Math.Abs(a)\n  }`);
  assert.equal(byRule(lintSource(good, {}, "Fixture.fcg").lintResult, "unknown-type").length, 0);
});

test("checker: missing-return flags fall-through, accepts guaranteed returns", () => {
  const missing = H(`  func Run() int {\n    var y = Math.Abs(1)\n  }`);
  const missingHits = byRule(lintSource(missing, {}, "Fixture.fcg").lintResult, "missing-return");
  assert.equal(missingHits.length, 1);
  assert.equal(missingHits[0].severity, "error");

  const direct = H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    return y\n  }`);
  assert.equal(byRule(lintSource(direct, {}, "Fixture.fcg").lintResult, "missing-return").length, 0);

  const branches = H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    if (y > 0) {\n      return y\n    } else {\n      return 0\n    }\n  }`);
  assert.equal(byRule(lintSource(branches, {}, "Fixture.fcg").lintResult, "missing-return").length, 0);

  const partialBranch = H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    if (y > 0) {\n      return y\n    }\n  }`);
  assert.equal(byRule(lintSource(partialBranch, {}, "Fixture.fcg").lintResult, "missing-return").length, 1);

  const voidFn = H(`  func Run() {\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintSource(voidFn, {}, "Fixture.fcg").lintResult, "missing-return").length, 0);
});

test("checker: type-mismatch flags literal assignments incompatible with scalar declarations", () => {
  const badDecl = H(`  func Run() {\n    var x int = "hello"\n    Math.Abs(x)\n  }`);
  const hits = byRule(lintSource(badDecl, {}, "Fixture.fcg").lintResult, "type-mismatch");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
  assert.match(hits[0].message, /expected int, actual string/);

  const badAssign = H(`  func Run() {\n    var x int = 1\n    x = "hello"\n    Math.Abs(x)\n  }`);
  assert.equal(byRule(lintSource(badAssign, {}, "Fixture.fcg").lintResult, "type-mismatch").length, 1);

  const good = H(`  func Run() {\n    var x int = 1\n    var f float = 2\n    var s string = "hi"\n    var b bool = true\n    x = 3\n    f = 2.5\n    Math.Abs(x)\n  }`);
  assert.equal(byRule(lintSource(good, {}, "Fixture.fcg").lintResult, "type-mismatch").length, 0);
});

test("checker: call-arity flags wrong argument counts against resolved signatures", () => {
  const bad = H(`  func Run() {\n    Math.Abs(1, 2, 3)\n  }`);
  // Math.fcc resolution depends on the host Studio install (indexer
  // CorePath); in environments without it the rule stays silent by
  // design, so only assert when the signature actually resolved.
  const hits = byRule(lintSource(bad, {}, "Fixture.fcg").lintResult, "call-arity");
  if (hits.length > 0) {
    assert.equal(hits.length, 1);
    assert.match(hits[0].message, /expects 1 argument/);
  }

  const good = H(`  func Run() {\n    Math.Abs(1)\n  }`);
  assert.equal(byRule(lintSource(good, {}, "Fixture.fcg").lintResult, "call-arity").length, 0);

  // Bare calls to same-file functions resolve against own declarations.
  const local = H(`  func Helper(a int, b int) int {\n    return a + b\n  }\n  func Run() {\n    var y = Helper(1)\n    Math.Abs(y)\n  }`);
  const localHits = byRule(lintSource(local, {}, "Fixture.fcg").lintResult, "call-arity");
  assert.equal(localHits.length, 1);
  assert.match(localHits[0].message, /expects 2 argument/);
});
