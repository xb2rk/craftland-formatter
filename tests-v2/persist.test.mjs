import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { WorkspaceIndex } from "../src-v2/symbols/index.mjs";
import {
  hashSource,
  isValidSnapshot,
  restoreIndex,
  serializeIndex,
} from "../src-v2/symbols/persist.mjs";
import { searchWorkspaceSymbols, getMemberCompletions } from "../src-v2/symbols/query.mjs";
import { createFsHost } from "../src-v2/service/fs-host.mjs";
import { createIndexStore } from "../src-v2/service/index-store.mjs";

const MATHLIB_PATH = "/proj/Assets/Scripts/Core/MathLib.fcg";
const MAIN_PATH = "/proj/Assets/Scripts/Game/Main.fcg";
const MATHLIB = 'import "StdLibrary.fcc" as StdLibrary\ngraph MathLib {\n  func GetDouble(v int) int { return v }\n}\n';
const MAIN = 'import "../Core/MathLib.fcg" as MathLib\ngraph Main {\n  func Run() { var v = MathLib.GetDouble(1) }\n}\n';

function makeIndex() {
  const existing = new Set([MATHLIB_PATH, MAIN_PATH]);
  const index = new WorkspaceIndex({ exists: (p) => existing.has(p), isDirectory: () => false });
  index.setFile(MATHLIB_PATH, MATHLIB);
  index.setFile(MAIN_PATH, MAIN);
  return index;
}

test("serialize/restore roundtrip preserves query results without reparsing", () => {
  const original = makeIndex();
  const snapshot = serializeIndex(original);
  assert.equal(isValidSnapshot(snapshot), true);
  assert.equal(snapshot.files.length, 2);

  const current = new Map([[MATHLIB_PATH, MATHLIB], [MAIN_PATH, MAIN]]);
  const { index, reused, rebuilt, dropped } = restoreIndex(
    snapshot,
    { exists: () => false },
    (p) => current.get(p) ?? null,
  );
  assert.deepEqual(reused.sort(), [MATHLIB_PATH, MAIN_PATH].sort());
  assert.deepEqual(rebuilt, []);
  assert.deepEqual(dropped, []);

  assert.deepEqual(
    searchWorkspaceSymbols(index, "GetDouble").map((s) => s.name),
    searchWorkspaceSymbols(original, "GetDouble").map((s) => s.name),
  );
  assert.deepEqual(
    getMemberCompletions(index, MAIN_PATH, "MathLib", "Get").map((c) => c.label),
    ["GetDouble"],
  );
});

test("changed content is rebuilt, missing content is dropped", () => {
  const snapshot = serializeIndex(makeIndex());
  const changedMain = MAIN.replace("Run()", "Run2()");
  const current = new Map([[MATHLIB_PATH, MATHLIB], [MAIN_PATH, changedMain]]);
  const { index, rebuilt } = restoreIndex(snapshot, { exists: () => false }, (p) => current.get(p) ?? null, );
  assert.deepEqual(rebuilt, [MAIN_PATH]);
  assert.equal(searchWorkspaceSymbols(index, "Run2").length, 1);

  const droppedResult = restoreIndex(snapshot, { exists: () => false }, () => null);
  assert.deepEqual(droppedResult.dropped.sort(), [MATHLIB_PATH, MAIN_PATH].sort());
  assert.deepEqual(droppedResult.index.paths(), []);
});

test("hashSource is stable and content-sensitive", () => {
  assert.equal(hashSource("abc"), hashSource("abc"));
  assert.notEqual(hashSource("abc"), hashSource("abd"));
  assert.equal(isValidSnapshot(null), false);
  assert.equal(isValidSnapshot({ version: 999, files: [] }), false);
});

test("index store saves and loads a snapshot; corruption loads as null", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fc-format-v2-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cacheFile = join(dir, "index-cache.json");
  const store = createIndexStore(cacheFile);

  assert.equal(store.load(), null);
  store.save(makeIndex());
  const loaded = store.load();
  assert.ok(loaded && isValidSnapshot(loaded));

  writeFileSync(cacheFile, "{ not json", "utf8");
  assert.equal(store.load(), null);

  store.save(makeIndex());
  const restored = store.restore(
    { exists: () => false },
    (p) => (p === MATHLIB_PATH ? MATHLIB : p === MAIN_PATH ? MAIN : null),
  );
  assert.ok(restored);
  assert.equal(restored.reused.length, 2);
  assert.equal(readFileSync(cacheFile, "utf8").includes("GetDouble"), true);
});

test("fs host finds the Assets root and library dirs on a real temp tree", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fc-format-v2-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "Assets", "Scripts", "Core"), { recursive: true });
  writeFileSync(join(dir, "Assets", "Scripts", "Core", "Main.fcg"), "graph Main {}\n", "utf8");

  const host = createFsHost(join(dir, "Assets", "Scripts", "Core", "Main.fcg"));
  assert.equal(host.assetsRoot.replaceAll("\\", "/"), dir.replaceAll("\\", "/") + "/Assets");
  assert.equal(host.exists(join(dir, "Assets", "Scripts", "Core", "Main.fcg")), true);
  assert.equal(host.isDirectory(join(dir, "Assets", "Scripts")), true);
  assert.ok(Array.isArray(host.stdlibDirs));
});
