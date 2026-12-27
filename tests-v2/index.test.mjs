import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { WorkspaceIndex } from "../src-v2/symbols/index.mjs";
import {
  findDefinition,
  getDocumentLinks,
  getDocumentSymbols,
  getLocalCompletions,
  getMemberCompletions,
  getSignatureHelp,
  searchWorkspaceSymbols,
} from "../src-v2/symbols/query.mjs";

const MATHLIB_PATH = "/proj/Assets/Scripts/Core/MathLib.fcg";
const MAIN_PATH = "/proj/Assets/Scripts/Game/Main.fcg";

const MATHLIB = [
  'import "StdLibrary.fcc" as StdLibrary',
  "graph MathLib {",
  "  _SCALE int = 2",
  "  func GetDouble(value int) int { return value }",
  "  func GetTriple(value int) int { return value }",
  "  func GetSum(a int, b int) int { return a }",
  "}",
  "",
].join("\n");

const MAIN = [
  'import "StdLibrary.fcc" as StdLibrary',
  'import "../Core/MathLib.fcg" as MathLib',
  "graph Main {",
  "  func LocalMethod() int { return 1 }",
  "  func Run() {",
  "    var v = MathLib.GetDouble(21)",
  "    var s = MathLib.GetSum(1, ",
  "  }",
  "}",
  "",
].join("\n");

function makeIndex() {
  const existing = new Set([MATHLIB_PATH, MAIN_PATH]);
  const host = { exists: (p) => existing.has(p), isDirectory: () => false };
  const index = new WorkspaceIndex(host);
  index.setFile(MATHLIB_PATH, MATHLIB);
  index.setFile(MAIN_PATH, MAIN);
  return index;
}

test("document symbols come from the index", () => {
  const index = makeIndex();
  const symbols = getDocumentSymbols(index, MATHLIB_PATH);
  assert.deepEqual(symbols.map((s) => s.name), ["MathLib"]);
  assert.deepEqual(
    symbols[0].children.map((s) => s.name),
    ["_SCALE", "GetDouble", "GetTriple", "GetSum"],
  );
  assert.deepEqual(getDocumentSymbols(index, "/nope.fcg"), []);
});

test("workspace symbol search ranks exact above prefix and respects limit/abort", () => {
  const index = makeIndex();
  const exact = searchWorkspaceSymbols(index, "MathLib");
  assert.equal(exact[0].name, "MathLib");
  assert.equal(exact[0].kind, "Graph");

  const prefix = searchWorkspaceSymbols(index, "Get");
  // v1 scoring: prefix 500 + length bonus (50 - len) — shorter names win ties.
  assert.deepEqual(prefix.map((s) => s.name), ["GetSum", "GetDouble", "GetTriple"]);

  assert.deepEqual(searchWorkspaceSymbols(index, ""), []);
  assert.equal(searchWorkspaceSymbols(index, "Get", { maxResults: 1 }).length, 1);

  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(searchWorkspaceSymbols(index, "Get", { signal: controller.signal }), []);
});

test("member completions resolve through imports and filter by prefix", () => {
  const index = makeIndex();
  const all = getMemberCompletions(index, MAIN_PATH, "MathLib", "Get");
  assert.deepEqual(all.map((c) => c.label), ["GetDouble", "GetTriple", "GetSum"]);
  assert.equal(all[0].insertSnippet, "GetDouble($0)");
  assert.deepEqual(
    getMemberCompletions(index, MAIN_PATH, "MathLib", "GetT").map((c) => c.label),
    ["GetTriple"],
  );
  assert.deepEqual(getMemberCompletions(index, MAIN_PATH, "UnknownAlias", ""), []);
});

test("local completions suggest import aliases only, never local functions", () => {
  const index = makeIndex();
  const completions = getLocalCompletions(index, MAIN_PATH, "Math");
  assert.deepEqual(completions.map((c) => [c.label, c.kind]), [["MathLib", "Import"]]);
  assert.ok(!getLocalCompletions(index, MAIN_PATH, "").some((c) => c.label === "LocalMethod"));
});

test("definition jumps to cross-file members and import paths, defers locals", () => {
  const index = makeIndex();
  const callLine = "    var v = MathLib.GetDouble(21)";
  const offset = callLine.indexOf("GetDouble") + 2;
  const def = findDefinition(index, MAIN_PATH, callLine, offset);
  assert.ok(def);
  assert.equal(def.filePath, MATHLIB_PATH);
  assert.equal(MATHLIB.slice(def.range.start, def.range.end), "GetDouble");

  const localLine = "  func LocalMethod() int { return 1 }";
  assert.equal(findDefinition(index, MAIN_PATH, localLine, localLine.indexOf("LocalMethod") + 2), null);

  const importLine = 'import "../Core/MathLib.fcg" as MathLib';
  const jump = findDefinition(index, MAIN_PATH, importLine, importLine.indexOf("MathLib.fcg"));
  assert.equal(jump.filePath, MATHLIB_PATH);
});

test("signature help resolves member calls and tracks the active parameter", () => {
  const index = makeIndex();
  const line = "    var s = MathLib.GetSum(1, ";
  const help = getSignatureHelp(index, MAIN_PATH, line, line.length);
  assert.ok(help, JSON.stringify(help));
  assert.equal(help.label, "GetSum(a int, b int) : int");
  assert.deepEqual(help.parameters, ["a int", "b int"]);
  assert.equal(help.activeParameter, 1);

  const localLine = "    LocalMethod(";
  assert.equal(getSignatureHelp(index, MAIN_PATH, localLine, localLine.length), null);
});

test("document links resolve reachable imports only", () => {
  const index = makeIndex();
  const links = getDocumentLinks(index, MAIN_PATH);
  assert.deepEqual(links.map((l) => l.targetFilePath), [MATHLIB_PATH]);
});

test("incremental updates: setFile replaces, removeFile drops", () => {
  const index = makeIndex();
  assert.equal(searchWorkspaceSymbols(index, "GetDouble").length, 1);

  index.setFile(MATHLIB_PATH, MATHLIB.replace("GetDouble", "GetQuadruple"));
  assert.equal(searchWorkspaceSymbols(index, "GetDouble").length, 0);
  assert.equal(searchWorkspaceSymbols(index, "GetQuadruple").length, 1);

  index.removeFile(MATHLIB_PATH);
  assert.equal(searchWorkspaceSymbols(index, "GetQuadruple").length, 0);
  assert.deepEqual(getMemberCompletions(index, MAIN_PATH, "MathLib", ""), []);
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

test("corpus gate: indexes the configured corpus and answers queries", (t) => {
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const candidates = [
    process.env.FC_FORMAT_CORPUS_DIR,
    process.env.FC_CORPUS_DIR,
    join(packageRoot, "..", "..", "Assets", "Scripts"),
  ].filter(Boolean).map((p) => resolve(p));
  const files = [...new Set(candidates.flatMap(collectFcFiles))];
  if (files.length < 100) {
    t.skip("No FC corpus configured (set FC_FORMAT_CORPUS_DIR)");
    return;
  }

  const existing = new Set(files);
  const index = new WorkspaceIndex({
    exists: (p) => existing.has(p),
    isDirectory: () => false,
  });
  const started = performance.now();
  for (const path of files) index.setFile(path, readFileSync(path, "utf8"));
  const buildMs = performance.now() - started;

  assert.equal(index.paths().length, files.length);
  const hits = searchWorkspaceSymbols(index, "Graph", { maxResults: 5 });
  assert.ok(hits.length > 0, "expected workspace hits on the real corpus");
  for (const hit of hits) {
    assert.ok(existing.has(hit.filePath), hit.filePath);
    assert.ok(hit.range && Number.isInteger(hit.range.start));
  }
  // Snapshot import edges resolve for at least one real file with imports.
  const withImports = files.find((p) => index.getEntry(p)?.imports.length > 0);
  assert.ok(withImports);
  const entry = index.getEntry(withImports);
  const resolvedCount = entry.imports.filter((imp) => index.resolveImport(withImports, imp)).length;
  assert.ok(resolvedCount > 0, "expected at least one resolved import in corpus");
  console.log("corpus index: " + files.length + " files in " + buildMs.toFixed(0) + "ms");
});

test("broken in-progress code still answers completions via tolerant parse", () => {
  const index = makeIndex();
  const broken = 'import "../Core/MathLib.fcg" as MathLib\ngraph Main {\n  func Run() {\n    var v = MathLib.GetD\n';
  index.setFile(MAIN_PATH, broken);
  const completions = getMemberCompletions(index, MAIN_PATH, "MathLib", "GetD");
  assert.deepEqual(completions.map((c) => c.label), ["GetDouble"]);
});
