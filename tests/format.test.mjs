import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { computeRangeEdits, formatSource } from "../src/format/format.mjs";

const importLine = 'import "StdLibrary.fcc" as StdLibrary\n';
const graphWith = (body) =>
  importLine + "graph Demo {\n  func Run() {\n    " + body + "\n  }\n}\n";

/** @param {string} source @param {"fcg" | "fcc"} [kind] @param {object} [options] */
function formatted(source, kind = "fcg", options) {
  const result = formatSource(source, kind, options);
  assert.notEqual(result.output, null, JSON.stringify(result.diagnostics));
  return result.output;
}

const GOLDENS = [
  [
    "messy basics normalize spacing and braces",
    'import "StdLibrary.fcc" as StdLibrary\ngraph Demo{func Run( ){var x=1+2\nif x>0{Do( x )}else{Do2()}}}\n',
    "fcg",
    undefined,
    'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    var x = 1 + 2\n    if x > 0 {\n      Do(x)\n    } else {\n      Do2()\n    }\n  }\n}\n',
  ],
  [
    "switch clauses sit flush, bodies indent one level (GRAMMAR §7.10)",
    graphWith("switch v {\n    case 1:\n      Do()\n    default:\n      Do2()\n    }"),
    "fcg",
    undefined,
    'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    switch v {\n    case 1:\n      Do()\n    default:\n      Do2()\n    }\n  }\n}\n',
  ],
  [
    "default parameter keeps = basicLit spacing",
    "func ColorGet(r int,g int,b int,a int=255) Color\n",
    "fcc",
    undefined,
    "func ColorGet(r int, g int, b int, a int = 255) Color\n",
  ],
  [
    "comments stay attached and survive",
    'import "StdLibrary.fcc" as StdLibrary\n// leading comment\ngraph Demo {\n  // inside comment\n  func Run() { // trailing\n    Do() // after call\n  }\n}\n',
    "fcg",
    undefined,
    'import "StdLibrary.fcc" as StdLibrary\n// leading comment\ngraph Demo {\n  // inside comment\n  func Run() {\n    // trailing\n    Do()  // after call\n  }\n}\n',
  ],
  [
    "imports sort into library/contracts/scripts groups (GRAMMAR §12.8)",
    'import "EditorGenLib.fcc" as EditorGenLib\nimport "../Utils/Zeta.fcg" as Zeta\nimport "StdLibrary.fcc" as StdLibrary\nimport "../Contracts/Foo.fcc" as Foo\nimport "Convert.fcc" as Convert\ngraph Demo {}\n',
    "fcg",
    undefined,
    'import "Convert.fcc" as Convert\nimport "StdLibrary.fcc" as StdLibrary\nimport "EditorGenLib.fcc" as EditorGenLib\n\nimport "../Contracts/Foo.fcc" as Foo\n\nimport "../Utils/Zeta.fcg" as Zeta\n\ngraph Demo {}\n',
  ],
  [
    "canonical headers strip redundant parens on request",
    graphWith("if (ready) { Go() }"),
    "fcg",
    { "syntax.canonicalHeaders": "canonical" },
    'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    if ready {\n      Go()\n    }\n  }\n}\n',
  ],
  [
    "pragma ignore protects the next entry byte-for-byte",
    graphWith("// fc-format-ignore\n    var   weird    =    1\n    Do()"),
    "fcg",
    undefined,
    'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    // fc-format-ignore\n    var   weird    =    1\n    Do()\n  }\n}\n',
  ],
  [
    "localized string stays flat",
    graphWith('var s = LocString{"key", {1, 2}}'),
    "fcg",
    undefined,
    'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    var s = LocString{"key", {1, 2}}\n  }\n}\n',
  ],
];

for (const [name, input, kind, options, expected] of GOLDENS) {
  test("golden: " + name, () => {
    assert.equal(formatted(input, kind, options), expected);
  });
}

test("golden: bare call wraps breakAll with trailing comma (GRAMMAR §12.5)", () => {
  const source = graphWith("FooBar(alpha, beta, gamma)");
  const output = formatted(source, "fcg", { "wrap.calls": "auto", printWidth: 24 });
  assert.ok(
    output.includes("    FooBar(\n      alpha,\n      beta,\n      gamma,\n    )"),
    output,
  );
});

test("golden: value call wraps without trailing comma, hug close (GRAMMAR §12.5)", () => {
  const source = importLine +
    "graph Demo {\n  func Run() int {\n    return FooBar(alpha, beta, gamma)\n  }\n}\n";
  const output = formatted(source, "fcg", { "wrap.calls": "auto", printWidth: 30 });
  assert.ok(
    output.includes("    return FooBar(\n      alpha,\n      beta,\n      gamma)"),
    output,
  );
});

test("wrap.parameters preserve keeps direct source breaks; auto reflattens", () => {
  const input = "event Changed(firstLongParameter int,\nsecondLongParameter int)\n";
  const preserved = formatted(input, "fcc");
  assert.equal(preserved, "event Changed(firstLongParameter int,\n  secondLongParameter int)\n");
  assert.equal(formatted(preserved, "fcc"), preserved, "preserve must be idempotent");
  const flat = formatted(input, "fcc", { "wrap.parameters": "auto" });
  assert.equal(flat, "event Changed(firstLongParameter int, secondLongParameter int)\n");
});

test("field alignment pads equals signs to one column (GRAMMAR §12.9)", () => {
  const source = memberSource('  _SHORT int = 1\n  _MUCH_LONGER_NAME string = "x"');
  const output = formatted(source);
  const lines = output.split("\n").filter((line) => line.includes(" = "));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].indexOf("="), lines[1].indexOf("="), output);
});

function memberSource(member) {
  return importLine + "graph Demo {\n  " + member + "\n}\n";
}

test("collection alignment pads colons to one column in multiline layout", () => {
  const source = graphWith('var m = Map<string, int>{\n      "one": 1,\n      "longerkey": 2,\n    }');
  const output = formatted(source);
  const lines = output.split("\n").filter((line) => line.includes(": ") && line.trim().startsWith('"'));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].indexOf(":"), lines[1].indexOf(":"), output);
  assert.ok(output.includes("Map<string, int>{"), "generic head must glue: " + output);
});

test("compact operator spacing applies when configured", () => {
  const output = formatted(graphWith("var x = a + b"), "fcg", { "spacing.operators": "compact" });
  assert.ok(output.includes("var x=a+b"), output);
});

test("multiline collection without trailing comma is a parse diagnostic, no output", () => {
  const source = graphWith('var m = Map<string, int>{\n      "one": 1\n    }');
  const result = formatSource(source, "fcg");
  assert.equal(result.output, null);
  assert.ok(result.diagnostics.some((d) => d.code === "expected-trailing-comma"));
});

test("malformed inputs yield null output with diagnostics, never partial text", () => {
  const bad = [
    graphWith("switch 1 {\n    case 1\n      Do()\n    }"),
    importLine + "graph Demo {\n  func Run() {\n",
    graphWith("var x = "),
    "/* unterminated",
    "\uFEFFgraph Demo {}\n",
  ];
  for (const source of bad) {
    const result = formatSource(source, "fcg");
    assert.equal(result.output, null, JSON.stringify(source.slice(0, 40)));
    assert.ok(result.diagnostics.length >= 1);
  }
});

test("idempotent on every golden input", () => {
  for (const [name, input, kind, options] of GOLDENS) {
    const once = formatted(input, kind, options);
    const twice = formatted(once, kind, options);
    assert.equal(twice, once, name);
  }
});

test("range edits reproduce the full format and stay empty on clean regions", () => {
  const source = graphWith("var   x=1\n    Do( x )");
  const full = formatted(source);
  const { edits, diagnostics } = computeRangeEdits(source, "fcg", { start: 0, end: source.length });
  assert.deepEqual(diagnostics, []);
  assert.ok(edits.length >= 1);
  let applied = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    applied = applied.slice(0, edit.start) + edit.newText + applied.slice(edit.end);
  }
  assert.equal(applied, full);

  const cleanStart = full.indexOf("Do(x)");
  const clean = computeRangeEdits(full, "fcg", { start: cleanStart, end: cleanStart + 4 });
  assert.deepEqual(clean.edits, []);
});

test("range edits: pure deletion hunk does not insert a spurious blank line", () => {
  // Extra blank line before final graph brace should be removed by formatting.
  const source = 'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    Do()\n  }\n\n}\n';
  const full = formatted(source);
  assert.equal(full, 'import "StdLibrary.fcc" as StdLibrary\n\ngraph Demo {\n  func Run() {\n    Do()\n  }\n}\n');

  // Whole-range edit application must match full format exactly (regression: deletion hunk).
  const res = computeRangeEdits(source, "fcg", { start: 0, end: source.length });
  assert.deepEqual(res.diagnostics, []);
  let applied = source;
  for (const edit of [...res.edits].sort((a, b) => b.start - a.start)) {
    applied = applied.slice(0, edit.start) + edit.newText + applied.slice(edit.end);
  }
  assert.equal(applied, full);
});

test("mutation fuzz: formatting never crashes and output (when present) is idempotent", () => {
  let seed = 0x51ab3;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const base = graphWith("switch v {\n    case 1:\n      Do(x)\n    default:\n      Other()\n    }");
  const alphabet = "abcXYZ019 _\t\n\"'`#/*+-=<>!:;,(){}[].";
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const at = Math.floor(rand() * base.length);
    const mode = Math.floor(rand() * 3);
    let mutated;
    if (mode === 0) mutated = base.slice(0, at) + base.slice(at + 1);
    else if (mode === 1) mutated = base.slice(0, at) + alphabet[Math.floor(rand() * alphabet.length)] + base.slice(at);
    else mutated = base.slice(0, at);
    let result;
    assert.doesNotThrow(() => { result = formatSource(mutated, "fcg"); });
    if (result.output !== null) {
      const again = formatSource(result.output, "fcg");
      assert.equal(again.output, result.output, "idempotent for mutated input #" + iteration);
    }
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

test("formats the target corpus idempotently when a corpus directory is configured", (t) => {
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
    const once = formatSource(source, kind);
    if (once.output === null) {
      const first = once.diagnostics[0];
      failures.push(path + ": null output (" + (first ? first.code + " line " + first.line : "?") + ")");
      continue;
    }
    const twice = formatSource(once.output, kind);
    if (twice.output !== once.output) {
      failures.push(path + ": not idempotent");
    }
    if (failures.length >= 10) break;
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});
