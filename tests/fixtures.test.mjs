import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { formatSource, lintSource } from "../src/index.mjs";
import { parseSource } from "../src/syntax/parser.mjs";

const FIXTURES_ROOT = fileURLToPath(new URL("./fixtures/", import.meta.url));

function readText(file) {
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

function maybeReadJson(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

function pickInput(dir) {
  for (const name of ["input.fcg", "input.fcc"]) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function normalizeDiagnostics(diagnostics) {
  return (diagnostics ?? []).map((d) => ({
    code: d.code ?? d.ruleId ?? null,
    severity: d.severity ?? "error",
    message: d.message ?? "",
  }));
}

function projectDiagnostics(actual, expected) {
  // Allow expected entries to omit fields (partial match) for maintainability.
  return actual.map((d, i) => {
    const e = expected[i] ?? {};
    const out = {};
    for (const key of ["code", "severity", "message"]) {
      if (Object.prototype.hasOwnProperty.call(e, key)) out[key] = d[key];
    }
    return out;
  });
}

test("fixtures: format cases (input -> expected) are idempotent and match expected", async (t) => {
  const dirs = listDirs(path.join(FIXTURES_ROOT, "format"));
  if (dirs.length === 0) {
    t.skip("no format fixtures");
    return;
  }
  for (const dir of dirs) {
    const name = path.relative(FIXTURES_ROOT, dir).replace(/\\/g, "/");
    await t.test(name, () => {
      const inputFile = pickInput(dir);
      assert.ok(inputFile, `missing input.fcg/input.fcc in ${name}`);
      const ext = path.extname(inputFile).slice(1);
      const expectedFile = path.join(dir, "expected" + path.extname(inputFile));
      assert.ok(fs.existsSync(expectedFile), `missing expected${path.extname(inputFile)} in ${name}`);
      const config = maybeReadJson(path.join(dir, "config.json")) ?? {};
      const input = readText(inputFile);
      const expected = readText(expectedFile);

      const once = formatSource(input, ext, config);
      assert.equal(once.output !== null, true, `format failed in ${name}: ${JSON.stringify(once.diagnostics ?? [])}`);
      assert.equal(once.output, expected, `format output mismatch in ${name}`);

      const twice = formatSource(once.output, ext, config);
      assert.equal(twice.output !== null, true, `reformat failed in ${name}: ${JSON.stringify(twice.diagnostics ?? [])}`);
      assert.equal(twice.output, once.output, `not idempotent in ${name}`);
    });
  }
});

test("fixtures: parse cases report expected diagnostics", async (t) => {
  const dirs = listDirs(path.join(FIXTURES_ROOT, "parse"));
  if (dirs.length === 0) {
    t.skip("no parse fixtures");
    return;
  }
  for (const dir of dirs) {
    const name = path.relative(FIXTURES_ROOT, dir).replace(/\\/g, "/");
    await t.test(name, () => {
      const inputFile = pickInput(dir);
      assert.ok(inputFile, `missing input.fcg/input.fcc in ${name}`);
      const ext = path.extname(inputFile).slice(1);
      const input = readText(inputFile);
      const result = parseSource(input, ext);
      const expected = maybeReadJson(path.join(dir, "diagnostics.json"));
      const okFlag = path.join(dir, "expect.ok");
      if (fs.existsSync(okFlag)) {
        assert.deepEqual(normalizeDiagnostics(result.diagnostics), [], `expected no diagnostics in ${name}`);
        assert.ok(result.tree, `expected parse tree in ${name}`);
        return;
      }
      assert.ok(expected, `missing diagnostics.json or expect.ok in ${name}`);
      const actual = normalizeDiagnostics(result.diagnostics);
      const wanted = normalizeDiagnostics(expected);
      assert.deepEqual(projectDiagnostics(actual, wanted), wanted);
    });
  }
});

test("fixtures: lint cases report expected diagnostics", async (t) => {
  const dirs = listDirs(path.join(FIXTURES_ROOT, "lint"));
  if (dirs.length === 0) {
    t.skip("no lint fixtures");
    return;
  }
  for (const dir of dirs) {
    const name = path.relative(FIXTURES_ROOT, dir).replace(/\\/g, "/");
    await t.test(name, () => {
      const inputFile = pickInput(dir);
      assert.ok(inputFile, `missing input.fcg/input.fcc in ${name}`);
      const input = readText(inputFile);
      const config = maybeReadJson(path.join(dir, "config.json")) ?? {};
      const result = lintSource(input, config, inputFile);
      const diagnostics = result?.lintResult?.diagnostics ?? result?.diagnostics ?? [];
      const expected = maybeReadJson(path.join(dir, "diagnostics.json"));
      assert.ok(expected, `missing diagnostics.json in ${name}`);
      const actual = normalizeDiagnostics(diagnostics);
      const wanted = normalizeDiagnostics(expected);
      assert.deepEqual(projectDiagnostics(actual, wanted), wanted);
    });
  }
});
