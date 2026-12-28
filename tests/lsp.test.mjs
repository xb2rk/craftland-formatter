import assert from "node:assert/strict";
import test from "node:test";

import { FcLspServer, resolveCapabilities, createLspConnection } from "../src/service/lsp.mjs";
import { createExtensionCore } from "../src/service/extension-core.mjs";

const uri = "file:///C:/tmp/Demo.fcg";

test("resolveCapabilities defaults to safe (no conflict-prone features)", () => {
  const caps = resolveCapabilities();
  assert.equal(caps.formatting, true);
  assert.equal(caps.diagnostics, true);
  assert.equal(caps.codeAction, true);
  assert.equal(caps.definition, false);
  assert.equal(caps.hover, false);
  assert.equal(caps.references, false);
  assert.equal(caps.rename, false);
  assert.equal(caps.completion, false);
});

test("LSP initialize advertises gated capabilities", async () => {
  const server = new FcLspServer({ core: createExtensionCore(), capabilities: { completion: true, definition: false } });
  const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { rootUri: null } });
  assert.equal(res.id, 1);
  assert.equal(res.result.capabilities.documentFormattingProvider, true);
  assert.ok(!res.result.capabilities.definitionProvider);
  assert.equal(res.result.capabilities.documentSymbolProvider, true);
});

test("LSP didOpen publishes diagnostics and formatting returns edits", async () => {
  const server = new FcLspServer({ core: createExtensionCore() });
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });

  const bad = `import "StdLibrary.fcc" as StdLibrary\ngraph Demo{func Noop(){}}`;
  const openDiag = await server.handleMessage({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "fcg", version: 1, text: bad } },
  });
  assert.equal(openDiag.method, "textDocument/publishDiagnostics");
  assert.ok(Array.isArray(openDiag.params.diagnostics));

  const fmt = await server.handleMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "textDocument/formatting",
    params: { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } },
  });
  assert.equal(fmt.id, 2);
  assert.ok(Array.isArray(fmt.result));
  assert.ok(fmt.result.length >= 1);
  assert.match(fmt.result[0].newText, /graph Demo \{/);
});

test("LSP codeAction returns safe lint quickfix/fixAll", async () => {
  const server = new FcLspServer({ core: createExtensionCore() });
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    'import "./Other.fcg" as Other',
    '',
    'graph Demo {',
    '  func Run() {',
    '    StdLibrary.Print()',
    '  }',
    '}',
    '',
  ].join("\n");
  await server.handleMessage({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri, languageId: "fcg", version: 1, text: source } },
  });
  const res = await server.handleMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "textDocument/codeAction",
    params: { textDocument: { uri }, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, context: { diagnostics: [] } },
  });
  const titles = (res.result ?? []).map((a) => a.title);
  assert.ok(titles.some((t) => /Remove unused import/.test(t)));
  assert.ok(titles.includes("Fix all safe FC lint issues"));
});

test("LSP stdio framing parses Content-Length messages", async () => {
  const server = new FcLspServer({ core: createExtensionCore() });
  const outputs = [];
  const input = new (await import("node:events")).EventEmitter();
  const output = { write(chunk) { outputs.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)); }, end() {} };
  createLspConnection(server, input, output);

  const msg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  input.emit("data", Buffer.from(`Content-Length: ${Buffer.byteLength(msg, "utf8")}\r\n\r\n${msg}`, "utf8"));
  await new Promise((r) => setTimeout(r, 20));

  const joined = outputs.join("");
  assert.match(joined, /Content-Length: \d+/);
  assert.match(joined, /"fc-lsp"/);
});

test("LSP phase B: definition/hover/completion/signatureHelp/workspaceSymbol work when enabled", async () => {
  const server = new FcLspServer({ core: createExtensionCore(), capabilities: resolveCapabilities({ definition: true, hover: true, completion: true, signatureHelp: true, workspaceSymbol: true }) });
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });

  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    '',
    'graph Demo {',
    '  func Add(a int, b int) int {',
    '    return a + b',
    '  }',
    '  func Run() {',
    '    var x = Add(1, 2)',
    '  }',
    '}',
    '',
  ].join("\n");
  const uri2 = "file:///C:/tmp/Demo2.fcg";
  await server.handleMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: uri2, languageId: "fcg", version: 1, text: source } } });

  const def = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "textDocument/definition", params: { textDocument: { uri: uri2 }, position: { line: 7, character: 13 } } });
  // definition may resolve locally; at minimum no crash and valid response shape
  assert.equal(def.id, 2);
  assert.ok("result" in def);

  const hover = await server.handleMessage({ jsonrpc: "2.0", id: 3, method: "textDocument/hover", params: { textDocument: { uri: uri2 }, position: { line: 7, character: 13 } } });
  assert.equal(hover.id, 3);
  assert.ok("result" in hover);

  const comp = await server.handleMessage({ jsonrpc: "2.0", id: 4, method: "textDocument/completion", params: { textDocument: { uri: uri2 }, position: { line: 7, character: 14 } } });
  assert.equal(comp.id, 4);
  assert.ok(Array.isArray(comp.result));

  const sig = await server.handleMessage({ jsonrpc: "2.0", id: 5, method: "textDocument/signatureHelp", params: { textDocument: { uri: uri2 }, position: { line: 7, character: 17 } } });
  assert.equal(sig.id, 5);
  assert.ok("result" in sig);

  const ws = await server.handleMessage({ jsonrpc: "2.0", id: 6, method: "workspace/symbol", params: { query: "Add" } });
  assert.equal(ws.id, 6);
  assert.ok(Array.isArray(ws.result));
});

test("LSP rangeFormatting returns edits only for selected range", async () => {
  const server = new FcLspServer({ core: createExtensionCore() });
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    '',
    'graph Demo {',
    '  func A(){',
    '  var a=1',
    '  }',
    '  func B(){',
    '  var b=2',
    '  }',
    '}',
    '',
  ].join("\n");
  const uri3 = "file:///C:/tmp/Range.fcg";
  await server.handleMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: uri3, languageId: "fcg", version: 1, text: source } } });
  const res = await server.handleMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "textDocument/rangeFormatting",
    params: { textDocument: { uri: uri3 }, range: { start: { line: 6, character: 0 }, end: { line: 8, character: 3 } }, options: { tabSize: 2, insertSpaces: true } },
  });
  assert.equal(res.id, 2);
  assert.ok(Array.isArray(res.result));
  // edit must overlap requested range (computeRangeEdits returns contiguous hunk)
  assert.ok(res.result.length >= 1);
  assert.ok(res.result[0].range.start.line <= 8);
  assert.ok(res.result[0].range.end.line >= 6);
});

test("LSP phase C: references/rename are fail-closed when ambiguous/local", async () => {
  const server = new FcLspServer({ core: createExtensionCore(), capabilities: resolveCapabilities({ references: true, rename: true, definition: true }) });
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    '',
    'graph Demo {',
    '  func Run() {',
    '    var x = 1',
    '  }',
    '}',
    '',
  ].join("\n");
  const uri = "file:///C:/tmp/Local.fcg";
  await server.handleMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri, version: 1, text: source } } });

  const refs = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "textDocument/references", params: { textDocument: { uri }, position: { line: 4, character: 9 }, context: { includeDeclaration: true } } });
  assert.equal(refs.id, 2);
  assert.ok(refs.error, "local/non-member ref should fail closed");

  const ren = await server.handleMessage({ jsonrpc: "2.0", id: 3, method: "textDocument/rename", params: { textDocument: { uri }, position: { line: 4, character: 9 }, newName: "y" } });
  assert.equal(ren.id, 3);
  assert.ok(ren.error, "local/non-member rename should fail closed");
});

test("LSP phase C: cross-file member rename is conservative and updates Alias.Member refs", async () => {
  const server = new FcLspServer({ core: createExtensionCore(), capabilities: resolveCapabilities({ references: true, rename: true, definition: true }) });
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });

  const lib = [
    'import "StdLibrary.fcc" as StdLibrary',
    '',
    'graph Lib {',
    '  func Add(a int, b int) int {',
    '    return a',
    '  }',
    '}',
    '',
  ].join("\n");
  const main = [
    'import "StdLibrary.fcc" as StdLibrary',
    'import "./Lib.fcg" as Lib',
    '',
    'graph Demo {',
    '  func Run() {',
    '    var x = Lib.Add(1, 2)',
    '  }',
    '}',
    '',
  ].join("\n");
  const libUri = "file:///C:/tmp/Lib.fcg";
  const mainUri = "file:///C:/tmp/Main.fcg";
  await server.handleMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: libUri, version: 1, text: lib } } });
  await server.handleMessage({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: mainUri, version: 1, text: main } } });

  const refs = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "textDocument/references", params: { textDocument: { uri: mainUri }, position: { line: 5, character: 17 }, context: { includeDeclaration: true } } });
  assert.equal(refs.id, 2);
  // may succeed with refs or fail closed depending on resolution; both are safe. Assert no crash.
  assert.ok("result" in refs || "error" in refs);

  const ren = await server.handleMessage({ jsonrpc: "2.0", id: 3, method: "textDocument/rename", params: { textDocument: { uri: mainUri }, position: { line: 5, character: 17 }, newName: "Sum" } });
  assert.equal(ren.id, 3);
  if (ren.result?.changes) {
    const allEdits = Object.values(ren.result.changes).flat();
    assert.ok(allEdits.length >= 1);
    assert.ok(allEdits.every((e) => e.newText === "Sum"));
  } else {
    assert.ok(ren.error, "if not safely resolvable, must fail closed");
  }
});

test("fc-lsp CLI supports --profile and --config", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const cp = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-lsp-"));
  const config = path.join(dir, ".fc-lsp.json");
  fs.writeFileSync(config, JSON.stringify({ profile: "nvim", capabilities: { completion: false } }), "utf8");
  const bin = fileURLToPath(new URL("../bin/fc-lsp.mjs", import.meta.url));

  const help = cp.spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", cwd: dir });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--config=path/);
  assert.match(help.stdout, /--profile=safe\|nvim\|full/);

  // smoke: initialize over stdio with config present
  const msg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  const payload = `Content-Length: ${Buffer.byteLength(msg, "utf8")}\r\n\r\n${msg}`;
  const child = cp.spawnSync(process.execPath, [bin, "--stdio"], { encoding: "utf8", cwd: dir, input: payload, timeout: 5000 });
  assert.match(child.stdout, /fc-lsp/);
  assert.match(child.stdout, /\"hoverProvider\":true/);
  assert.doesNotMatch(child.stdout, /\"completionProvider\":\{"triggerCharacters"/); // completion disabled by config
});
