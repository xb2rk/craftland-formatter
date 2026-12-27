import assert from "node:assert/strict";
import test from "node:test";

import {
  STOP_CALLS,
  extractDomain,
  extractGraph,
  extractPlatform,
  normalizeId,
  stemOfRepoPath,
} from "../src-v2/graphify/extractor.mjs";
import { computeCircularCycles, queryBlastRadius } from "../src-v2/graphify/query.mjs";
import { WorkspaceIndex } from "../src-v2/symbols/index.mjs";

const ROOT = "/repo";
const CONTRACT = ROOT + "/Assets/Scripts/Contracts/CustomEvent.fcc";
const MATHLIB = ROOT + "/Assets/Scripts/Core/MathLib.fcg";
const MAIN = ROOT + "/Assets/Scripts/Game/Main.fcg";

function fixtureIndex() {
  const existing = new Set([CONTRACT, MATHLIB, MAIN]);
  const index = new WorkspaceIndex({
    exists: (p) => existing.has(p),
    isDirectory: () => false,
    assetsRoot: ROOT + "/Assets",
  });
  index.setFile(CONTRACT, [
    'import "StdLibrary.fcc" as StdLibrary',
    "event Pinged(count int)",
    "",
  ].join("\n"));
  index.setFile(MATHLIB, [
    'import "StdLibrary.fcc" as StdLibrary',
    "graph MathLib {",
    "  func GetDouble(v int) int { return v }",
    "  func _Private(v int) int { return v }",
    "  func OnAwake() {}",
    "}",
    "",
  ].join("\n"));
  index.setFile(MAIN, [
    'import "StdLibrary.fcc" as StdLibrary',
    'import "../Core/MathLib.fcg" as MathLib',
    "graph Main {",
    "  event Pinged(count int) {}",
    "  func Run() {",
    "    var v = MathLib.GetDouble(1)",
    "    Dispatch(Pinged)",
    "    StdLibrary.Format(\"x\")",
    "  }",
    "}",
    "",
  ].join("\n"));
  return index;
}

test("normalizeId, stem and domain helpers port v1 behaviour", () => {
  assert.equal(normalizeId("Server_InventoryManager"), "server_inventorymanager");
  assert.equal(stemOfRepoPath("Assets/Scripts/Core/MathLib.fcg"), "assets_scripts_core_mathlib");
  assert.equal(extractDomain("Assets/Scripts/Systems/Inventory/Server_X.fcg"), "Systems/Inventory");
  assert.equal(extractDomain("Assets/Scripts/Core/MathLib.fcg"), "Core");
  assert.equal(extractDomain("elsewhere/File.fcg"), "General");
  assert.equal(extractPlatform("Assets/Scripts/Client_UI.fcg", ""), "client");
  assert.equal(extractPlatform("Assets/Scripts/Server_X.fcg", ""), "server");
  assert.equal(extractPlatform("Assets/Scripts/Shared.fcg", "[platform_server]"), "server");
  assert.ok(STOP_CALLS.has("clamp"));
});

test("extractGraph builds modules, events and public functions; suppresses noise", () => {
  const extraction = extractGraph(fixtureIndex(), { repoRoot: ROOT });
  const ids = new Set(extraction.nodes.map((n) => n.id));

  assert.ok(ids.has("assets_scripts_contracts_customevent"));
  assert.ok(ids.has("assets_scripts_core_mathlib"));
  assert.ok(ids.has("event_pinged"));
  assert.ok(ids.has("assets_scripts_core_mathlib_getdouble"));
  assert.ok(!ids.has("assets_scripts_core_mathlib_private"), "private helpers suppressed");
  assert.ok(!ids.has("assets_scripts_core_mathlib_onawake"), "lifecycle suppressed");

  const rel = (e) => e.relation;
  assert.ok(extraction.edges.some((e) => rel(e) === "imports" && e.target === "assets_scripts_core_mathlib"));
  assert.ok(extraction.edges.some((e) => rel(e) === "subscribes" && e.target === "event_pinged"));
  assert.ok(extraction.edges.some((e) => rel(e) === "publishes" && e.target === "event_pinged"));
  assert.ok(extraction.edges.some(
    (e) => rel(e) === "calls" && e.target === "assets_scripts_core_mathlib_getdouble",
  ));
  assert.ok(!extraction.edges.some((e) => e.target.includes("stdlib")), "stdlib suppressed");
});

test("computeCircularCycles finds mutual import cycles only", () => {
  const adj = new Map([
    ["a", ["b"]],
    ["b", ["a"]],
    ["c", ["a"]],
    ["d", []],
  ]);
  const cycles = computeCircularCycles(adj, ["a", "b", "c", "d"]);
  assert.deepEqual(cycles.get("a"), ["b"]);
  assert.deepEqual(cycles.get("b"), ["a"]);
  assert.equal(cycles.has("c"), false);
  assert.equal(cycles.has("d"), false);
});

test("queryBlastRadius: direct dependents, event cascade, hub suppression, errors", () => {
  const extraction = extractGraph(fixtureIndex(), { repoRoot: ROOT });

  const funcResult = queryBlastRadius(extraction, "MathLib.GetDouble");
  assert.equal(funcResult.target.label, "MathLib.GetDouble");
  assert.ok(funcResult.direct_dependents.some((d) => d.label === "Main"), JSON.stringify(funcResult));

  const eventResult = queryBlastRadius(extraction, "Pinged");
  assert.equal(eventResult.target.id, "event_pinged");
  assert.ok(eventResult.event_cascade.length >= 1);
  assert.equal(eventResult.event_cascade[0].subscriber, "Main");

  const missing = queryBlastRadius(extraction, "NoSuchSymbol");
  assert.ok(missing.error.includes("not found"));

  const hubbed = queryBlastRadius(extraction, "MathLib", { hubThreshold: 0 });
  assert.equal(hubbed.hub_suppressed, true);
  assert.deepEqual(hubbed.indirect_tier2, []);
});
