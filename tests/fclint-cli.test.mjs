import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../bin/fclint.mjs", import.meta.url));

function fixture(callback) {
  const directory = fs.mkdtempSync(join(tmpdir(), "fclint-cli-"));
  try {
    return callback(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    ...options,
  });
}

test("fclint --stdin-filepath lints stdin and returns JSON diagnostics", () => fixture((directory) => {
  const file = join(directory, "Demo.fcg");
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

  const result = run(["--stdin-filepath", file, "--format", "json"], { input: source, cwd: directory });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].diagnostics[0].ruleId, "no-unused-imports");
  assert.equal(parsed[0].diagnostics[0].fix.applicability, "safe");
}));

test("fclint --stdin-filepath reports clean source with exit 0", () => fixture((directory) => {
  const file = join(directory, "Demo.fcg");
  const source = [
    'import "StdLibrary.fcc" as StdLibrary',
    '',
    'graph Demo {',
    '  func Run() {',
    '    StdLibrary.Print()',
    '  }',
    '}',
    '',
  ].join("\n");

  const result = run(["--stdin-filepath", file, "--format", "json"], { input: source, cwd: directory });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed, []);
}));

test("fclint --stdin-filepath rejects positional args", () => {
  const result = run(["--stdin-filepath", "x.fcg", "other.fcg"], { input: "" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--stdin-filepath/);
});