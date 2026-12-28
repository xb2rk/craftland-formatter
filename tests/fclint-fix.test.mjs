import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../bin/fclint.mjs", import.meta.url));

function fixture(callback) {
  const directory = fs.mkdtempSync(join(tmpdir(), "fclint-fix-"));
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

test("fclint --fix applies safe unused-import fixes in place", () => fixture((directory) => {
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
  fs.writeFileSync(file, source, "utf8");

  const result = run(["--fix", "--format", "json", file], { cwd: directory });
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.deepEqual(out, []);
  const fixed = fs.readFileSync(file, "utf8");
  assert.ok(!fixed.includes('import "./Other.fcg" as Other'));
  assert.ok(fixed.includes('import "StdLibrary.fcc" as StdLibrary'));
}));

test("fclint --fix with stdin is rejected", () => {
  const result = run(["--fix", "--stdin-filepath", "x.fcg"], { input: "" });
  assert.equal(result.status, 2);
});