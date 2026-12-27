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
import { lintSource } from "../src-v2/lint/engine.mjs";
import { WorkspaceIndex } from "../src-v2/symbols/index.mjs";
import { createFsHost } from "../src-v2/service/fs-host.mjs";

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

const CONTRACTS = `tuple Inner {
  Count int = 0
}
tuple ProbeData {
  Count int = 0
  Name string = ""
  Inner Inner
}
`;
const H = (body) => `import "Math.fcc" as Math\nimport "Contracts/ProbeTypes.fcc" as ProbeTypes\n\ngraph Probe {\n${body}\n}\n`;
// NOTE: a Map index-assignment case (m["k"] = "hello" on Map<string,int>)
// was evaluated during the audit and dropped: the compiler accepted it
// in one editorGen state and rejected it in another, so it cannot serve
// as stable differential evidence. The checker stays silent on Map
// index assignment (List-only), which is safe under either verdict.
// NOTE (2026-12-12 probes 6-11): `Id<int>(1)` generic-call syntax,
// Map-terminal assignment and `(1 + "s") * 2` parenthesized binary
// were ACCEPTED by the compiler under the pre-regeneration
// editorGen (probe6) but REJECTED consistently afterward (probes
// 7-10 plus a dedicated 3x stability probe). The current editorGen
// state is the evidence base; cases above pin the rejected shapes.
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
    name: "nested-list-member-assign-lit",
    source: H(`  func Run() {\n    var xs List<List<ProbeTypes.ProbeData>>\n    xs[0][1].Count = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "call-result-index-member-assign-lit",
    source: H(`  func MakeList() List<ProbeTypes.ProbeData> {\n    var xs List<ProbeTypes.ProbeData>\n    return xs\n  }\n  func Run() {\n    MakeList()[0].Count = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "call-result-nested-member-assign-lit",
    source: H(`  func Make() ProbeTypes.ProbeData {\n    var d ProbeTypes.ProbeData\n    return d\n  }\n  func Run() {\n    Make().Inner.Count = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "map-of-list-index-assign-lit",
    source: H(`  func Run() {\n    var m Map<string, List<int>>\n    m["k"][0] = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "map-index-member-assign-lit",
    source: H(`  func Run() {\n    var m Map<string, ProbeTypes.ProbeData>\n    m["k"].Count = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "index-read-decl-mismatch",
    source: H(`  func Run() {\n    var xs List<string>\n    var n int = xs[0]\n    Math.Abs(n)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "index-read-assign-mismatch",
    source: H(`  func Run() {\n    var xs List<string>\n    var n int\n    n = xs[0]\n    Math.Abs(n)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "member-read-call-arg",
    source: H(`  func Run() {\n    var d ProbeTypes.ProbeData\n    Math.Abs(d.Name)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "plain-var-call-arg",
    source: H(`  func Run() {\n    var s string = "x"\n    Math.Abs(s)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "index-read-call-arg",
    source: H(`  func Run() {\n    var xs List<string>\n    Math.Abs(xs[0])\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "nested-list-index-read-arg",
    source: H(`  func Run() {\n    var xs List<List<string>>\n    Math.Abs(xs[0][0])\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "binary-in-call-arg",
    source: H(`  func Run() {\n    Math.Abs(1 + "s")\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "deep-binary-int-first",
    source: H(`  func Run() {\n    var x int = 1 + 2 + "s"\n    Math.Abs(x)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "unary-minus-string",
    source: H(`  func Run() {\n    var x = -"s"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "plain-var-assign-lenient",
    source: H(`  func Run() {\n    var n int = 3\n    var s string\n    s = n\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "inferred-type-mismatch",
  },
  {
    name: "member-read-assign-lenient",
    source: H(`  func Run() {\n    var d ProbeTypes.ProbeData\n    var s string\n    s = d.Count\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "inferred-type-mismatch",
  },
  {
    name: "assign-from-call-lenient",
    source: H(`  func MakeInt() int {\n    return 1\n  }\n  func Run() {\n    var s string = MakeInt()\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "inferred-type-mismatch",
  },
  {
    name: "member-assign-from-var-lenient",
    source: H(`  func Run() {\n    var d ProbeTypes.ProbeData\n    var n int = 3\n    d.Name = n\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "inferred-type-mismatch",
  },
  {
    name: "index-elem-assign-from-var-lenient",
    source: H(`  func Run() {\n    var xs List<string>\n    var n int = 3\n    xs[0] = n\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "inferred-type-mismatch",
  },
  {
    name: "deep-binary-string-first",
    source: H(`  func Run() {\n    var s string = "x" + 1 + 2\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: true,
    expectNoRule: "inferred-type-mismatch",
  },
  {
    name: "reverse-var-assign",
    source: H(`  func Run() {\n    var s string = "x"\n    var n int\n    n = s\n    Math.Abs(n)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "reverse-var-decl",
    source: H(`  func Run() {\n    var s string = "x"\n    var n int = s\n    Math.Abs(n)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "reverse-member-assign",
    source: H(`  func Run() {\n    var d ProbeTypes.ProbeData\n    var s string = "x"\n    d.Count = s\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "reverse-call-result-decl",
    source: H(`  func MakeStr() string {\n    return "x"\n  }\n  func Run() {\n    var n int = MakeStr()\n    Math.Abs(n)\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
  },
  {
    name: "generic-call-syntax",
    source: H(`  func Id(v int) int {\n    return v\n  }\n  func Run() {\n    var y = Id<int>(1)\n    Math.Abs(y)\n  }`),
    expectCompilerAccept: false,
    expectRule: "call-arity",
    expectSeverity: "error",
  },
  {
    name: "map-terminal-assign-lit",
    source: H(`  func Run() {\n    var m Map<string, int>\n    m["k"] = "hello"\n    Math.Abs(1)\n  }`),
    expectCompilerAccept: false,
    expectRule: "type-mismatch",
    expectSeverity: "error",
  },
  {
    name: "nested-binary-paren-decl",
    source: H(`  func Run() int {\n    var x int = (1 + "s") * 2\n    return x\n  }`),
    expectCompilerAccept: false,
    expectRule: "inferred-type-mismatch",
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

    // v2 lint is pure: hand it an index over the scratch project (imports
    // resolved lazily from disk through the fs host, like the service CLI).
    const index = new WorkspaceIndex(createFsHost(scratch));
    index.setFile(join(assets, "Contracts", "ProbeTypes.fcc"), CONTRACTS);
    const ensureIndexed = (fromPath, rawPath) => {
      const resolved = index.resolveImport(fromPath, { path: rawPath });
      if (resolved && !index.getEntry(resolved) && existsSync(resolved)) {
        index.setFile(resolved, readFileSync(resolved, "utf8"));
      }
    };
    ensureIndexed(fixturePath, "Math.fcc");
    ensureIndexed(fixturePath, "StdLibrary.fcc");
    ensureIndexed(fixturePath, "Contracts/ProbeTypes.fcc");
    const { lintResult } = lintSource(c.source, {}, fixturePath, index);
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
