import assert from "node:assert/strict";
import test from "node:test";

import * as api from "../src/index.mjs";

test("public facade exports exactly the supported surface", () => {
  assert.deepEqual(Object.keys(api).sort(), [
    "BUILTIN_RULES",
    "ConfigError",
    "NodeKind",
    "OPTIONS",
    "PARSE_DIAGNOSTIC_CODES",
    "RULES_BY_ID",
    "SourceText",
    "WorkspaceIndex",
    "applySafeLintFixes",
    "buildProjectIndex",
    "computeCircularCycles",
    "computeRangeEdits",
    "createFileUnit",
    "createNode",
    "createSourceText",
    "defaultLeaves",
    "extractGraph",
    "findDefinition",
    "formatSource",
    "getDocumentLinks",
    "getDocumentSymbols",
    "getFoldingRanges",
    "getLocalCompletions",
    "getMemberCompletions",
    "getSignatureHelp",
    "hashSource",
    "isNodeKind",
    "isObject",
    "isValidSnapshot",
    "lexSource",
    "lintDocument",
    "lintSource",
    "nestLeaves",
    "optionLeaves",
    "parseSource",
    "parseTolerantSource",
    "queryBlastRadius",
    "restoreIndex",
    "searchWorkspaceSymbols",
    "serializeIndex",
    "validateLeaf",
  ]);
});

test("facade entries are wired to the real implementations", () => {
  assert.equal(typeof api.lexSource, "function");
  assert.equal(api.NodeKind.SwitchStatement, "SwitchStatement");
  assert.equal(api.NodeKind.SwitchClause, "SwitchClause");
  assert.equal(api.isNodeKind("SwitchClause"), true);
  assert.equal(api.isNodeKind("Nope"), false);
  const node = api.createNode(api.NodeKind.File, 0, 3);
  assert.deepEqual(node, { kind: "File", start: 0, end: 3, children: [] });
  assert.throws(() => api.createNode("Nope", 0, 1), TypeError);
});
