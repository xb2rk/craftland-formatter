import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import test from "node:test";

const root = new URL("../src-v2", import.meta.url);
const rootPath = resolve(root.pathname.replace(/^\/([A-Za-z]:)/, "$1"));

function collectMjs(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectMjs(full));
    else if (entry.isFile() && entry.name.endsWith(".mjs")) files.push(full);
  }
  return files.sort();
}

const allFiles = collectMjs(rootPath);
const purePackages = ["lex", "config", "syntax", "core"];

/** Imports a pure package may make, by package segment under src-v2/. */
const ALLOWED = {
  lex: new Set(["lex", "core"]),
  config: new Set(["config"]),
  core: new Set(["core"]),
  syntax: new Set(["syntax", "lex", "core"]),
};

function packageOf(file) {
  const rel = relative(rootPath, file);
  return rel.split(sep)[0];
}

function importSpecifiers(source) {
  const specifiers = [];
  for (const match of source.matchAll(/(?:from\s+|import\s+)["']([^"']+)["']/g)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

test("pure core packages contain no IO, env or process access", () => {
  const banned = [/node:fs/, /node:child_process/, /node:os/, /process\.env/];
  const offenders = [];
  for (const file of allFiles) {
    const source = readFileSync(file, "utf8");
    for (const pattern of banned) {
      if (pattern.test(source)) offenders.push(relative(rootPath, file) + " matches " + pattern);
    }
  }
  assert.deepEqual(offenders, []);
});

test("pure packages only import relatively and only inward", () => {
  const violations = [];
  for (const file of allFiles) {
    const pkg = packageOf(file);
    if (!purePackages.includes(pkg)) continue;
    const source = readFileSync(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith(".")) {
        violations.push(relative(rootPath, file) + " imports non-relative " + specifier);
        continue;
      }
      const target = resolve(join(file, ".."), specifier);
      const targetPkg = packageOf(target);
      if (!ALLOWED[pkg].has(targetPkg)) {
        violations.push(
          relative(rootPath, file) + " (" + pkg + ") imports " + targetPkg + " via " + specifier,
        );
      }
    }
  }
  assert.deepEqual(violations, []);
});
