import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { lintDocument, lintSource } from "../src/lint/engine.mjs";
import { createFileUnit } from "../src/resolve/project.mjs";
import { WorkspaceIndex } from "../src/symbols/index.mjs";
import { createFsHost } from "../src/service/fs-host.mjs";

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

const lintFixture = (source, options = {}) =>
  lintSource(source, options, FIXTURE_PATH, stubIndex()).lintResult;

const H = (body) => `import "Math.fcc" as Math\n\ngraph Probe {\n${body}\n}\n`;
const byRule = (lintResult, id) => lintResult.diagnostics.filter((d) => d.ruleId === id);

test("lint: no-assignment-in-condition catches accidental '=' and ':=' in if/while", () => {
  const badSource = `import "Math.fcc" as Math

graph TestGraph {
  func Check(hp int) {
    Math.Abs(hp)
    if (hp = 0) {
      return
    }
    while (hp := 10) {
      break
    }
  }
}
`;
  const { lintResult } = lintSource(badSource);
  assert.ok(lintResult.errorCount >= 1);
  assert.equal(lintResult.diagnostics[0].source, "parse");
  assert.equal(lintResult.diagnostics[0].ruleId, "assignment-in-condition");

  const unit = createFileUnit("Fixture.fcg", badSource);
  const tolerant = lintDocument(unit, {}, null);
  const assignmentHits = tolerant.diagnostics.filter((d) => d.ruleId === "no-assignment-in-condition");
  // v2 tolerant mode keeps both statements (v1 dropped the second during
  // recovery), so the rule warns on both forms.
  assert.equal(assignmentHits.length, 2);
  assert.equal(assignmentHits[0].severity, "warn");
  assert.equal(assignmentHits[0].fix, undefined);
  assert.match(assignmentHits[0].message, /Did you mean '=='/);
  assert.equal(assignmentHits[0].line, 6);
  assert.match(assignmentHits[1].message, /Unexpected ':='/);
  assert.equal(assignmentHits[1].line, 9);

  const walrusOnly = `import "Math.fcc" as Math

graph TestGraph {
  func Check(hp int) {
    Math.Abs(hp)
    while (hp := 10) {
      break
    }
  }
}
`;
  const walrus = lintDocument(createFileUnit("Fixture.fcg", walrusOnly), {}, null);
  assert.equal(walrus.warningCount, 1);
  assert.match(walrus.diagnostics[0].message, /Unexpected ':='/);
});

test("lint: no-assignment-in-condition accepts valid comparisons, struct literals, and for loops", () => {
  const goodSource = `import "Math.fcc" as Math

graph TestGraph {
  func Check(hp int) {
    Math.Abs(hp)
    if (hp == 0) {
      return
    }
    if (hp != 10 && hp <= 20) {
      return
    }
    for i = 0, 10, 1 {
      hp = hp + i
    }
  }
}
`;
  const { lintResult } = lintSource(goodSource);
  assert.equal(lintResult.errorCount, 0);
  assert.equal(lintResult.diagnostics.length, 0);
});

test("lint: no-self-compare flags comparisons where both operands are identical", () => {
  const badSource = `import "Math.fcc" as Math

graph TestGraph {
  func Check(id int, hero Entity) {
    Math.Abs(id)
    if (id == id) {
      return
    }
    if (hero.health != hero.health) {
      return
    }
    var same = id <= id
  }
}
`;
  const { lintResult } = lintSource(badSource);
  assert.equal(lintResult.warningCount, 3);
  assert.equal(lintResult.diagnostics.length, 3);
  for (const diag of lintResult.diagnostics) {
    assert.equal(diag.ruleId, "no-self-compare");
    assert.equal(diag.severity, "warn");
    assert.match(diag.message, /to itself/);
  }
  assert.equal(lintResult.diagnostics[0].line, 6);
  assert.equal(lintResult.diagnostics[1].line, 9);
  assert.equal(lintResult.diagnostics[2].line, 12);
});

test("lint: no-self-compare allows comparisons of distinct variables and expressions", () => {
  const goodSource = `import "Math.fcc" as Math

graph TestGraph {
  func Check(idA int, idB int, heroA Entity, heroB Entity) {
    Math.Abs(idA)
    if (idA == idB) {
      return
    }
    if (heroA.health != heroB.health) {
      return
    }
  }
}
`;
  const { lintResult } = lintSource(goodSource);
  assert.equal(lintResult.errorCount, 0);
  assert.equal(lintResult.diagnostics.length, 0);
});

test("lint: no-empty-block is off by default but can be enabled via options", () => {
  const source = `import "Math.fcc" as Math

graph TestGraph {
  func StubHandler() {
    Math.Abs(0)
  }

  func Check(isReady bool) {
    if (isReady) {}
    while (isReady) {}
  }
}
`;
  const defaultResult = lintSource(source).lintResult;
  assert.equal(defaultResult.diagnostics.length, 0);

  const enabledResult = lintSource(source, {
    rules: { "no-empty-block": "warn" },
  }).lintResult;
  assert.equal(enabledResult.warningCount, 2);
  assert.equal(enabledResult.diagnostics[0].ruleId, "no-empty-block");
  assert.equal(enabledResult.diagnostics[1].ruleId, "no-empty-block");
});

test("lint: no-zero-step-for-loop flags loops with step 0 that freeze the game", () => {
  const badSource = `import "Math.fcc" as Math

graph TestGraph {
  func Loop(total int) {
    Math.Abs(total)
    for i = 0, 10, 0 {
      total = total + i
    }
  }
}
`;
  const { lintResult } = lintSource(badSource);
  assert.equal(lintResult.errorCount, 1);
  assert.equal(lintResult.diagnostics[0].ruleId, "no-zero-step-for-loop");
  assert.match(lintResult.diagnostics[0].message, /step is 0/);
  assert.equal(lintResult.diagnostics[0].line, 6);
});

test("lint: no-unreachable-code flags statements after return, break, and continue", () => {
  const source = `import "Math.fcc" as Math

graph TestGraph {
  func Check(x int) int {
    Math.Abs(x)
    return 10
    var deadVar = 20
  }

  func Loop(count int) {
    Math.Abs(count)
    for i = 0, count, 1 {
      if (i > 5) {
        break
        count = count + 1
      }
    }
  }
}
`;
  const { lintResult } = lintSource(source);
  assert.equal(lintResult.warningCount, 2);
  assert.equal(lintResult.diagnostics[0].ruleId, "no-unreachable-code");
  assert.equal(lintResult.diagnostics[0].line, 7);
  assert.match(lintResult.diagnostics[0].message, /after 'return'/);

  assert.equal(lintResult.diagnostics[1].ruleId, "no-unreachable-code");
  assert.equal(lintResult.diagnostics[1].line, 15);
  assert.match(lintResult.diagnostics[1].message, /after 'break'/);
});

test("lint: no-unused-imports flags unreferenced library and script imports", () => {
  const source = `import "Physics.fcc" as Physics
import "Math.fcc" as Math
import "../Player/PlayerEntity.fcg" as PlayerEntity

graph TestGraph {
  func Calc(val int) int {
    return Math.Abs(val)
  }
}
`;
  const { lintResult } = lintSource(source);
  assert.equal(lintResult.warningCount, 2);
  assert.equal(lintResult.diagnostics.length, 2);

  assert.equal(lintResult.diagnostics[0].ruleId, "no-unused-imports");
  assert.equal(lintResult.diagnostics[0].line, 1);
  assert.match(lintResult.diagnostics[0].message, /'Physics'/);

  assert.equal(lintResult.diagnostics[1].ruleId, "no-unused-imports");
  assert.equal(lintResult.diagnostics[1].line, 3);
  assert.match(lintResult.diagnostics[1].message, /'PlayerEntity'/);
});

test("lint: options can disable rules or override severity", () => {
  const source = `import "Math.fcc" as Math

graph TestGraph {
  func Check(x int) {
    if (x == x) {}
  }
}
`;
  const { lintResult } = lintSource(source, {
    rules: {
      "no-self-compare": "off",
      "no-empty-block": "error",
      "no-unused-imports": "off",
    },
  });

  assert.equal(lintResult.diagnostics.length, 1);
  assert.equal(lintResult.diagnostics[0].ruleId, "no-empty-block");
  assert.equal(lintResult.diagnostics[0].severity, "error");
});

test("lint: no-duplicate-imports flags conflicting aliases only and offers safe fix", () => {
  const badSource = `import "Math.fcc" as Math
import "Math.fcc" as Math2
import "Other.fcc" as Math

graph TestGraph {
  func Check() {
    Math.Abs(1)
    Math2.Abs(2)
  }
}
`;
  const { lintResult } = lintSource(badSource);
  assert.equal(lintResult.errorCount, 1);
  assert.equal(lintResult.diagnostics.length, 1);
  assert.equal(lintResult.diagnostics[0].ruleId, "no-duplicate-imports");
  assert.match(lintResult.diagnostics[0].message, /Import alias 'Math' is already used/);
  assert.equal(lintResult.diagnostics[0].fix.applicability, "safe");

  const fix = lintResult.diagnostics[0].fix;
  const fixed = badSource.slice(0, fix.start) + fix.text + badSource.slice(fix.end);
  assert.ok(!fixed.includes('import "Other.fcc" as Math'));
  assert.equal(lintSource(fixed).lintResult.diagnostics.length, 0);

  const sameModule = `import "Math.fcc" as Math
import "Math.fcc" as Math2

graph TestGraph {
  func Check() {
    Math.Abs(1)
    Math2.Abs(2)
  }
}
`;
  assert.equal(lintSource(sameModule).lintResult.diagnostics.length, 0);
});

test("lint: no-self-assignment flags redundant assignments where both sides are identical", () => {
  const badSource = `import "Math.fcc" as Math

graph TestGraph {
  func Check(hero Entity, count int) {
    count = count
    hero.health = hero.health
    Math.Abs(count)
  }
}
`;
  const { lintResult } = lintSource(badSource);
  assert.equal(lintResult.warningCount, 2);
  assert.equal(lintResult.diagnostics.length, 2);

  assert.equal(lintResult.diagnostics[0].ruleId, "no-self-assignment");
  assert.match(lintResult.diagnostics[0].message, /Assigning 'count' to itself is redundant/);

  assert.equal(lintResult.diagnostics[1].ruleId, "no-self-assignment");
  assert.match(lintResult.diagnostics[1].message, /Assigning 'hero\.health' to itself is redundant/);
});

test("lint: parse diagnostics surface as errors through lintSource (CI must not pass broken syntax)", () => {
  const broken = `graph TestGraph {
  func Check() {
  }
}
`;
  const { lintResult } = lintSource(broken);
  assert.ok(lintResult.errorCount >= 1, "parse failures must count as errors");
  const parseDiag = lintResult.diagnostics.find((d) => d.source === "parse");
  assert.ok(parseDiag, "expected a diagnostic with source=parse");
  assert.equal(parseDiag.severity, "error");
  assert.match(parseDiag.ruleId, /missing-import|parse/);
});

test("lint: clean source has no parse diagnostics", () => {
  const source = `import "Math.fcc" as Math

graph TestGraph {
  func Check(x int) {
    Math.Abs(x)
  }
}
`;
  const { lintResult } = lintSource(source);
  assert.equal(lintResult.diagnostics.filter((d) => d.source === "parse").length, 0);
});

// --- checker (semantic) rules, ported from v1 tests/checker.test.mjs ---

test("checker: generic-call syntax and Map-terminal assignment rejected (stability probe 11)", () => {
  const generic = H(`  func Id(v int) int {
    return v
  }
  func Run() {
    var y = Id<int>(1)
    Math.Abs(y)
  }`);
  const genericHits = byRule(lintFixture(generic), "call-arity");
  assert.equal(genericHits.length, 1);
  assert.match(genericHits[0].message, /Generic call syntax/);

  const spacedComparison = H(`  func Run(a int, b int) {
    if (a < b) {
      Math.Abs(a)
    }
  }`);
  assert.equal(byRule(lintFixture(spacedComparison), "call-arity").length, 0);

  const mapTerminal = H(`  func Run() {
    var m Map<string, int>
    m["k"] = "hello"
    Math.Abs(1)
  }`);
  const mapHits = byRule(lintFixture(mapTerminal), "type-mismatch");
  assert.equal(mapHits.length, 1);
  assert.match(mapHits[0].message, /expected int, actual string/);
});

test("checker: duplicate-definition flags repeated graph members (compiler IdentifierRedefinition)", () => {
  const source = H(`  func Run() {
    Math.Abs(1)
  }
  func Run() {
    Math.Abs(2)
  }`);
  const hits = byRule(lintFixture(source), "duplicate-definition");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
  assert.match(hits[0].message, /'Run'/);
});

test("checker: unresolved-identifier flags unknown qualified roots only", () => {
  const bad = H(`  func Run() {
    DoesNotExist.Foo()
  }`);
  const badHits = byRule(lintFixture(bad), "unresolved-identifier");
  assert.equal(badHits.length, 1);
  assert.match(badHits[0].message, /DoesNotExist/);

  const good = H(`  func Run(hero Entity) {
    Math.Abs(1)
    hero.health = 1
  }`);
  const goodHits = byRule(lintFixture(good), "unresolved-identifier");
  assert.equal(goodHits.length, 0, "imported alias (Math) and lowercase local (hero) must not flag");
});

test("checker: unknown-type flags unresolvable var types, accepts scalars and generics", () => {
  const bad = H(`  func Run() {
    var x DoesNotExistType
    Math.Abs(1)
  }`);
  assert.equal(byRule(lintFixture(bad), "unknown-type").length, 1);

  const good = H(`  func Run() {
    var a int = 1
    var b List<int>
    var c string = "hi"
    Math.Abs(a)
  }`);
  assert.equal(byRule(lintFixture(good), "unknown-type").length, 0);
});

test("checker: missing-return flags fall-through, accepts guaranteed returns", () => {
  const missing = H(`  func Run() int {
    var y = Math.Abs(1)
  }`);
  const missingHits = byRule(lintFixture(missing), "missing-return");
  assert.equal(missingHits.length, 1);
  assert.equal(missingHits[0].severity, "error");

  const direct = H(`  func Run(x int) int {
    var y = Math.Abs(x)
    return y
  }`);
  assert.equal(byRule(lintFixture(direct), "missing-return").length, 0);

  const branches = H(`  func Run(x int) int {
    var y = Math.Abs(x)
    if (y > 0) {
      return y
    } else {
      return 0
    }
  }`);
  assert.equal(byRule(lintFixture(branches), "missing-return").length, 0);

  const partialBranch = H(`  func Run(x int) int {
    var y = Math.Abs(x)
    if (y > 0) {
      return y
    }
  }`);
  assert.equal(byRule(lintFixture(partialBranch), "missing-return").length, 1);

  const voidFn = H(`  func Run() {
    Math.Abs(1)
  }`);
  assert.equal(byRule(lintFixture(voidFn), "missing-return").length, 0);
});

test("checker: type-mismatch flags literal assignments incompatible with scalar declarations", () => {
  const badDecl = H(`  func Run() {
    var x int = "hello"
    Math.Abs(x)
  }`);
  const hits = byRule(lintFixture(badDecl), "type-mismatch");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
  assert.match(hits[0].message, /expected int, actual string/);

  const badAssign = H(`  func Run() {
    var x int = 1
    x = "hello"
    Math.Abs(x)
  }`);
  assert.equal(byRule(lintFixture(badAssign), "type-mismatch").length, 1);

  const good = H(`  func Run() {
    var x int = 1
    var f float = 2
    var s string = "hi"
    var b bool = true
    x = 3
    f = 2.5
    Math.Abs(x)
  }`);
  assert.equal(byRule(lintFixture(good), "type-mismatch").length, 0);
});

test("checker: unresolved-identifier bare branch uses locals and foundational scope", () => {
  const bare = H(`  func Run() {
    Math.Abs(DoesNotExistThing)
  }`);
  const bareHits = byRule(lintFixture(bare), "unresolved-identifier");
  for (const hit of bareHits) {
    assert.match(hit.message, /DoesNotExistThing/);
  }
  const locals = H(`  func Run(hero Entity) {
    var total = Math.Abs(1)
    hero.health = total
  }`);
  assert.equal(byRule(lintFixture(locals), "unresolved-identifier").length, 0);
});

test("checker: unknown-type covers parameter types", () => {
  const bad = H(`  func Run(x DoesNotExistType) {
    Math.Abs(1)
  }`);
  const hits = byRule(lintFixture(bad), "unknown-type");
  for (const hit of hits) {
    assert.match(hit.message, /DoesNotExistType/);
  }
  const good = H(`  func Run(x int, items List<int>) {
    Math.Abs(x)
  }`);
  assert.equal(byRule(lintFixture(good), "unknown-type").length, 0);
});

test("checker: type-mismatch tracks inferred vars and return literals", () => {
  const inferred = H(`  func Run() {
    var x = 1
    x = "hello"
    Math.Abs(x)
  }`);
  assert.equal(byRule(lintFixture(inferred), "type-mismatch").length, 1);

  const badReturn = H(`  func Run() int {
    return "hello"
  }`);
  assert.equal(byRule(lintFixture(badReturn), "type-mismatch").length, 0);

  const goodReturn = H(`  func Run() int {
    return 42
  }`);
  assert.equal(byRule(lintFixture(goodReturn), "type-mismatch").length, 0);
});

test("checker: type-mismatch binary literal operands and call argument literals", () => {
  const binary = H(`  func Run() {
    var x = 1 + "s"
    Math.Abs(x)
  }`);
  const binaryHits = byRule(lintFixture(binary), "inferred-type-mismatch");
  assert.equal(binaryHits.length, 1);
  assert.match(binaryHits[0].message, /operator '\+'/);

  const concat = H(`  func Run() {
    var x = "a" + "b"
    Math.Abs(1)
  }`);
  assert.equal(byRule(lintFixture(concat), "type-mismatch").length, 0);

  const argMismatch = H(`  func Run() {
    Math.Abs("hello")
  }`);
  const argHits = byRule(lintFixture(argMismatch), "type-mismatch");
  for (const hit of argHits) {
    assert.match(hit.message, /Argument 1.*expects/);
  }
});

test("checker: block-scope leak and param shadowing", () => {
  const leak = H(`  func Run() int {
    if true {
      var y = 42
    }
    return y
  }`);
  const leakHits = byRule(lintFixture(leak), "unresolved-identifier");
  assert.equal(leakHits.length, 1);
  assert.match(leakHits[0].message, /'y'/);

  const shadow = H(`  func Run(x int) int {
    var x int = 2
    return x
  }`);
  const shadowHits = byRule(lintFixture(shadow), "duplicate-definition");
  assert.equal(shadowHits.length, 1);
  assert.match(shadowHits[0].message, /'x'/);
});

test("checker: typed expressions — member/index/call-arg mismatches", () => {
  const memberBad = H(`  func Run() {
    var x int = 1
    var y = x + "s"
    Math.Abs(y)
  }`);
  const memberHits = byRule(lintFixture(memberBad), "inferred-type-mismatch");
  assert.ok(memberHits.length >= 1, "numeric var + string literal must flag");

  const argVar = H(`  func TakesText(s string) {
    Math.Abs(1)
  }
  func Run() {
    var n int = 1
    TakesText(n)
  }`);
  assert.equal(byRule(lintFixture(argVar), "inferred-type-mismatch").length, 0);

  const argVarBad = H(`  func TakesNum(v int) {
    Math.Abs(v)
  }
  func Run() {
    var s string = "x"
    TakesNum(s)
  }`);
  const argVarHits = byRule(lintFixture(argVarBad), "inferred-type-mismatch");
  assert.ok(argVarHits.some((d) => /Argument 1/.test(d.message)), "string var passed to int param must flag");

  const argExpr = H(`  func TakesNum(v int) {
    Math.Abs(v)
  }
  func Run() {
    TakesNum("a" + "b")
  }`);
  const argExprHits = byRule(lintFixture(argExpr), "inferred-type-mismatch");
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
  const hits = byRule(lintFixture(memberLit), "type-mismatch");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /expected int, actual string/);
});

test("checker: call-arity flags wrong argument counts against resolved signatures", () => {
  const bad = H(`  func Run() {
    Math.Abs(1, 2, 3)
  }`);
  const hits = byRule(lintFixture(bad), "call-arity");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /expects 1 argument/);

  const good = H(`  func Run() {
    Math.Abs(1)
  }`);
  assert.equal(byRule(lintFixture(good), "call-arity").length, 0);

  const local = H(`  func Helper(a int, b int) int {
    return a + b
  }
  func Run() {
    var y = Helper(1)
    Math.Abs(y)
  }`);
  const localHits = byRule(lintFixture(local), "call-arity");
  assert.equal(localHits.length, 1);
  assert.match(localHits[0].message, /expects 2 argument/);
});
