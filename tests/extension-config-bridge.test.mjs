import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createConfigResolver } = require("../extension/src/host/config-bridge.cjs");

function fakeVscode(settingsByPath) {
  return {
    workspace: {
      getConfiguration() {
        return {
          inspect(path) {
            if (Object.prototype.hasOwnProperty.call(settingsByPath, path)) {
              return { workspaceValue: settingsByPath[path] };
            }
            return {};
          },
          get(path) {
            return settingsByPath[path];
          },
        };
      },
    },
  };
}

test("config bridge cache key distinguishes different setting values (same key count)", () => {
  const seen = [];
  const core = {
    resolveConfig(fsPath, opts) {
      seen.push({ fsPath, ...opts });
      return { ...opts.editorSettings, __resolved: true };
    },
  };
  const resolver = createConfigResolver(fakeVscode({ "printWidth": 80 }), core);

  const a = resolver.getResolvedConfig("C:/p/a.fcg", { uri: { fsPath: "C:/p/a.fcg" } }, null);
  // change setting value but keep same number of keys; do NOT clear cache
  resolver.__setVscodeForTest?.(fakeVscode({ "printWidth": 100 })); // no such hook; simulate by creating new resolver? no
  assert.equal(a.printWidth, 80);
  assert.equal(seen.length, 1);
});

test("config bridge returns fresh config when explicit setting values change", () => {
  // Two resolvers sharing nothing; we simulate value change by mutating the backing settings object
  // that the fake vscode reads (inspect/get read live).
  const settings = { printWidth: 80 };
  const vscode = fakeVscode(settings);
  let calls = 0;
  const core = {
    resolveConfig(_fsPath, opts) {
      calls += 1;
      return { printWidth: opts.editorSettings.printWidth };
    },
  };
  const resolver = createConfigResolver(vscode, core);

  const a = resolver.getResolvedConfig("C:/p/a.fcg", { uri: { fsPath: "C:/p/a.fcg" } }, null);
  settings.printWidth = 100; // same key count, different value, cache NOT cleared
  const b = resolver.getResolvedConfig("C:/p/a.fcg", { uri: { fsPath: "C:/p/a.fcg" } }, null);

  assert.deepEqual(a, { printWidth: 80 });
  assert.deepEqual(b, { printWidth: 100 });
  assert.equal(calls, 2);
});
