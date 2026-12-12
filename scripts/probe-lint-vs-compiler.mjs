#!/usr/bin/env node
/**
 * Differential probe: lint/checker verdicts vs the REAL compiler.
 *
 * Each case writes an isolated fixture project (editorGen copied from
 * the host project), lints the fixture IN PLACE (so import resolution
 * sees the same files the compiler sees), then compiles it with the
 * configured compiler. A case passes only when BOTH expectations
 * hold: compiler acceptance matches, and the expected lint rule is
 * present/absent as declared.
 *
 * This is the evidence gate for checker tiers: a rule may claim
 * Tier A (error) only when its cases here show the compiler rejecting
 * the same constructs. Run locally (needs Studio install + PVZ Temp
 * editorGen); exits 0 with SKIP when those are unavailable.
 *
 * Usage: node scripts/probe-lint-vs-compiler.mjs [--keep]
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lintSource } from "../src/lint/engine.mjs";

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repositoryRoot = resolve(packageRoot, "..", "..");
const configPath = join(repositoryRoot, "Temp", "UGCLanguage", "fcconfig.json");
const editorGenPath = join(repositoryRoot, "Temp", "UGCLanguage", "editorGen");

if (!existsSync(configPath) || !existsSync(editorGenPath)) {
  console.log("SKIP probe-lint-vs-compiler: fcconfig/editorGen not found (needs a Studio project checkout).");
  process.exit(0);
}
const config = JSON.parse(readFileSync(configPath, "utf8"));
const executable = config.CompilerExecutable;
if (!executable || !existsSync(executable)) {
  console.log(`SKIP probe-lint-vs-compiler: compiler not found at '${executable}'.`);
  process.exit(0);
}

const CONTRACTS = `tuple ProbeData {
  Count int = 0
  Name string = ""
}
`;
const H = (body) => `import "Math.fcc" as Math\nimport "Contracts/ProbeTypes.fcc" as ProbeTypes\n\ngraph Probe {\n${body}\n}\n`;
// NOTE: a Map index-assignment case (m["k"] = "hello" on Map<string,int>)
// was evaluated during the audit and dropped: the compiler accepted it
// in one editorGen state and rejected it in another, so it cannot serve
// as stable differential evidence. The checker stays silent on Map
// index assignment (List-only), which is safe under either verdict.
const CASES = [
  {
    name: "assign-in-condition",
    source: H(`  func Run(x int) {\n    Math.Abs(x)\n    if (x = 0) {\n      x = 1\n    }\n  }`),
    expectCompilerAccept: false,
    expectRule: "assignment-in-condition",
    expectSeverity: "error",
  },
  {
    name: "walrus-in-condition",
    source: H(`  func Run(x int) {\n    Math.Abs(x)\n    while (x := 10) {\n      break\n    }\n  }`),
    expectCompilerAccept: false,
    expectRule: "assignment-in-condition",
    expectSeverity: "error",
  },
  {
    name: "duplicate-import-same-alias",
    source: `import "Math.fcc" as Math\nimport "Math.fcc" as Math\n\ngraph Probe {\n  func Run() {\n    Math.Abs(1)\n  }\n}\n`,
    expectCompilerAccept: false,
    expectRule: "no-duplicate-imports",
    expectSeverity: "error",
  },
  {
    name: "duplicate-import-diff-alias",
    source: `import "Math.fcc" as Math\nimport "Math.fcc" as Math2\n\ngraph Probe {\n  func Run() {\n    Math.Abs(1)\n    Math2.Abs(2)\n  }\n}\n`,
    expectCompilerAccept: true,
    expectNoRule: "no-duplicate-imports",
  },
  {
    name: "missing-return",
    source: H(`  func Run() int {\n    var y = Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "missing-return",
    expectSeverity: "error",
  },
  {
    name: "type-mismatch-decl",
    source: H(`  func Run() {\n    var x int = "hello"\n    Math.Abs(x)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "wrong-arity",
    source: H(`  func Run() {\n    Math.Abs(1, 2, 3)\n  }`),
    expectCompilerAccept: false,
    expectRule: "call-arity",
    expectSeverity: "error",
  },
  {
    name: "return-type-mismatch (compiler lenient)",
    source: H(`  func Run() int {\n    return "hello"\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "type-mismatch",
  },
  {
    name: "bare-unresolved-identifier",
    source: H(`  func Run() {\n    Math.Abs(DoesNotExistThing)\n  }`),
    expectCompilerAccept: false,
    expectRule: "unresolved-identifier",
  },
  {
    name: "unknown-type",
    source: H(`  func Run() {\n    var x DoesNotExistType\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "unknown-type",
  },
  {
    name: "unresolved-identifier",
    source: H(`  func Run() {\n    DoesNotExist.Foo()\n  }`),
    expectCompilerAccept: false,
    expectRule: "unresolved-identifier",
  },
  {
    name: "duplicate-function",
    source: H(`  func Run() {\n    Math.Abs(1)\n  }\n  func Run() {\n    Math.Abs(2)\n  }`),
    expectCompilerAccept: false,
    expectRule: "duplicate-definition",
    expectSeverity: "error",
  },
  {
    name: "zero-step-for (policy, compiler accepts)",
    source: H(`  func Run(total int) {\n    Math.Abs(total)\n    for i = 0, 10, 0 {\n      total = total + i\n    }\n  }`),
    expectCompilerAccept: true,
    expectRule: "no-zero-step-for-loop",
    expectSeverity: "error",
  },
  {
    name: "call-arg-literal-mismatch",
    source: H(`  func Run() {\n    Math.Abs("hello")\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "binary-literal-mismatch",
    source: H(`  func Run() {\n    var x = 1 + "s"\n    Math.Abs(x)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
    expectSeverity: "warn",
  },
  {
    name: "block-scope-leak",
    source: H(`  func Run() int {\n    if true {\n      var y = 42\n    }\n    return y\n  }`),
    expectCompilerAccept: false,
    expectRule: "unresolved-identifier",
  },
  {
    name: "param-shadow-var",
    source: H(`  func Run(x int) int {\n    var x int = 2\n    return x\n  }`),
    expectCompilerAccept: false,
    expectRule: "duplicate-definition",
    expectSeverity: "error",
  },
  {
    name: "int-to-string-param-coercion",
    source: H(`  func TakesText(s string) {\n    Math.Abs(1)\n  }\n  func Run() {\n    var n int = 42\n    TakesText(n)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "type-mismatch",
  },
  {
    name: "index-elem-member-assign-mismatch",
    source: H(`  func Run() {\n    var xs List<ProbeTypes.ProbeData>\n    xs[0].Count = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "call-result-member-assign-mismatch",
    source: H(`  func Make() ProbeTypes.ProbeData {\n    var d ProbeTypes.ProbeData\n    return d\n  }\n  func Run() {\n    Make().Count = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "clean-baseline",
    source: H(`  func Run(x int) int {\n    var y = Math.Abs(x)\n    if (y > 0) {\n      return y\n    }\n    return 0\n  }`),
    expectCompilerAccept: true,
    expectCleanErrors: true,
  },
];

function runCase(c, keep) {
  const parent = mkdtempSync(join(tmpdir(), "fc-lint-probe-"));
  try {
    const scratch = resolve(parent);
    const assets = join(scratch, "Assets");
    mkdirSync(join(assets, "Contracts"), { recursive: true });
    const genParent = join(scratch, "Temp", "UGCLanguage");
    mkdirSync(genParent, { recursive: true });
    cpSync(editorGenPath, join(genParent, "editorGen"), { recursive: true });
    writeFileSync(join(assets, "Contracts", "ProbeTypes.fcc"), CONTRACTS, "utf8");
    const fixturePath = join(assets, "Fixture.fcg");
    writeFileSync(fixturePath, c.source, "utf8");

    const { lintResult } = lintSource(c.source, {}, fixturePath);
    const r = spawnSync(executable, ["-i", "Assets"], {
      cwd: scratch, encoding: "utf8", timeout: 60_000, windowsHide: true,
    });
    if (r.error) throw r.error;
    const compilerAccepted = r.status === 0;
    const head = ((r.stdout ?? "") + (r.stderr ?? "")).trim().split("\n").filter(Boolean).slice(0, 2).join(" | ").slice(0, 180);

    const problems = [];
    if (compilerAccepted !== c.expectCompilerAccept) {
      problems.push(`compiler accepted=${compilerAccepted}, expected ${c.expectCompilerAccept}`);
    }
    if (c.expectRule) {
      const hit = lintResult.diagnostics.find((d) => d.ruleId === c.expectRule);
      if (!hit) problems.push(`lint rule '${c.expectRule}' missing (got: ${lintResult.diagnostics.map((d) => d.ruleId).join(",") || "clean"})`);
      else if (c.expectSeverity && hit.severity !== c.expectSeverity) {
        problems.push(`rule '${c.expectRule}' severity ${hit.severity}, expected ${c.expectSeverity}`);
      }
    }
    if (c.expectNoRule && lintResult.diagnostics.some((d) => d.ruleId === c.expectNoRule)) {
      problems.push(`lint rule '${c.expectNoRule}' fired but must not`);
    }
    if (c.expectCleanErrors && lintResult.errorCount > 0) {
      problems.push(`clean case produced ${lintResult.errorCount} error(s)`);
    }
    return { problems, head };
  } finally {
    if (!keep && resolve(parent).startsWith(resolve(tmpdir()) + sep)) {
      rmSync(parent, { recursive: true, force: true });
    }
  }
}

const keep = process.argv.includes("--keep");
let failures = 0;
for (const c of CASES) {
  const { problems, head } = runCase(c, keep);
  if (problems.length) failures++;
  console.log(`${problems.length ? "FAIL" : "PASS"} ${c.name} | ${problems.join("; ") || head}`);
}
console.log(failures ? `\n${failures}/${CASES.length} probe cases FAILED` : `\nAll ${CASES.length} probe cases PASS`);
process.exit(failures ? 1 : 0);
