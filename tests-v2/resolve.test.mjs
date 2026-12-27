import assert from "node:assert/strict";
import test from "node:test";

import { isFoundationalType, SCALAR_TYPE_NAMES } from "../src-v2/resolve/foundational.mjs";
import {
  extractImportRecords,
  findAssetsRoot,
  resolveImportPath,
} from "../src-v2/resolve/imports.mjs";
import { buildProjectIndex, createFileUnit } from "../src-v2/resolve/project.mjs";

const GRAPH = 'import "StdLibrary.fcc" as StdLibrary\nimport GardenPlacement from "../Garden/GardenPlacement.fcg"\ngraph Demo {\n  func Run() {}\n}\n';

test("foundational types: scalars, generics and generated names are known", () => {
  assert.equal(isFoundationalType("int"), true);
  assert.equal(isFoundationalType("List"), true);
  assert.equal(isFoundationalType("Team"), true);
  assert.equal(isFoundationalType("Transform"), true);
  assert.equal(isFoundationalType("DefinitelyNotAType"), false);
  assert.ok(SCALAR_TYPE_NAMES.has("float"));
});

test("extractImportRecords reads library and script imports with aliases", () => {
  const unit = createFileUnit("/proj/Assets/Scripts/Demo.fcg", GRAPH);
  const records = extractImportRecords(unit);
  assert.equal(records.length, 2);
  assert.equal(records[0].path, "StdLibrary.fcc");
  assert.equal(records[0].alias, "StdLibrary");
  assert.equal(records[1].path, "../Garden/GardenPlacement.fcg");
  // Script import without `as` defaults the alias to the file stem.
  assert.equal(records[1].alias, "GardenPlacement");
});

test("createFileUnit tolerates broken code and salvages imports", () => {
  const broken = 'import "StdLibrary.fcc" as StdLibrary\ngraph Demo {\n  func Run() {\n    var x =\n';
  const unit = createFileUnit("/proj/Demo.fcg", broken);
  assert.ok(unit.tree !== null, "tolerant tree expected");
  assert.ok(unit.diagnostics.length >= 1);
  assert.equal(unit.tokens.map((t) => t.text).join(""), broken);
  assert.ok(unit.imports.length >= 1);
  assert.equal(unit.imports[0].alias, "StdLibrary");
});

/** Fake filesystem host: `existing` is the set of absolute paths that "exist". */
function fakeHost(existing, extra = {}) {
  const set = new Set(existing);
  return {
    exists: (p) => set.has(p),
    isDirectory: (p) => set.has(p),
    ...extra,
  };
}

test("resolveImportPath: explicit relative path wins first", () => {
  const host = fakeHost(["/proj/Assets/Garden/GardenPlacement.fcg"]);
  const resolved = resolveImportPath(
    "/proj/Assets/Scripts/Demo.fcg",
    "../Garden/GardenPlacement.fcg",
    host,
  );
  assert.equal(resolved, "/proj/Assets/Garden/GardenPlacement.fcg");
});

test("resolveImportPath: sibling basename, then Assets common dirs", () => {
  const host = fakeHost(["/proj/Assets/Scripts/Utils/Helper.fcg"]);
  // Sibling miss -> Assets/Scripts/Utils hit via common subs (assetsRoot given).
  const resolved = resolveImportPath("/proj/Assets/Scripts/Core/Main.fcg", "Helper.fcg", {
    ...host,
    assetsRoot: "/proj/Assets",
  });
  assert.equal(resolved, "/proj/Assets/Scripts/Utils/Helper.fcg");
});

test("resolveImportPath: basename index, editorGen, corePath, stdlib order", () => {
  const byIndex = resolveImportPath("/elsewhere/Main.fcg", "Indexed.fcg", {
    ...fakeHost([]),
    findByBasename: () => "/indexed/Indexed.fcg",
  });
  assert.equal(byIndex, "/indexed/Indexed.fcg");

  const editorGen = resolveImportPath("/elsewhere/Main.fcg", "EditorGenLib.fcc", {
    ...fakeHost(["/proj/Temp/UGCLanguage/editorGen/EditorGenLib.fcc"]),
    assetsRoot: "/proj/Assets",
    editorGenDir: "/proj/Temp/UGCLanguage/editorGen",
  });
  assert.equal(editorGen, "/proj/Temp/UGCLanguage/editorGen/EditorGenLib.fcc");

  const stdlib = resolveImportPath("/elsewhere/Main.fcg", "StdLibrary.fcc", {
    ...fakeHost(["/ext/library/release/StdLibrary.fcc"]),
    stdlibDirs: ["/missing", "/ext/library/release"],
  });
  assert.equal(stdlib, "/ext/library/release/StdLibrary.fcc");

  const missing = resolveImportPath("/elsewhere/Main.fcg", "Nope.fcg", fakeHost([]));
  assert.equal(missing, null);
});

test("findAssetsRoot walks up from a file path", () => {
  const dirs = new Set(["/proj/Assets", "/proj/Assets/Scripts", "/proj/Assets/Scripts/Core"]);
  const isDirectory = (p) => dirs.has(p);
  assert.equal(findAssetsRoot("/proj/Assets/Scripts/Core/Main.fcg", isDirectory), "/proj/Assets");
  assert.equal(findAssetsRoot("/proj/Assets/Scripts/Core", isDirectory), "/proj/Assets");
  assert.equal(findAssetsRoot("/elsewhere/Main.fcg", () => false), null);
});

test("buildProjectIndex links units through resolved imports", () => {
  const a = createFileUnit(
    "/proj/Assets/Scripts/Demo.fcg",
    'import "../Garden/GardenPlacement.fcg" as GardenPlacement\ngraph Demo {}\n',
  );
  const b = createFileUnit(
    "/proj/Assets/Scripts/../Garden/GardenPlacement.fcg",
    'import "StdLibrary.fcc" as StdLibrary\ngraph GardenPlacement {}\n',
  );
  const host = fakeHost(["/proj/Assets/Garden/GardenPlacement.fcg"]);
  const index = buildProjectIndex([a, b], host);
  assert.equal(index.files.size, 2);
  assert.equal(index.byBasename.get("gardenplacement.fcg"), b.path);
  const resolved = index.resolveImport(a.path, a.imports[0]);
  assert.equal(resolved, "/proj/Assets/Garden/GardenPlacement.fcg");
});
