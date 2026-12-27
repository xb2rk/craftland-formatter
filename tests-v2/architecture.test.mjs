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
const purePackages = ["lex", "config", "syntax", "core", "resolve", "symbols", "graphify", "lint"];

/** Imports a pure package may make, by package segment under src-v2/. */
const ALLOWED = {
  lex: new Set(["lex", "core"]),
  config: new Set(["config"]),
  core: new Set(["core"]),
  syntax: new Set(["syntax", "lex", "core"]),
  resolve: new Set(["resolve", "lex", "core", "syntax"]),
  symbols: new Set(["symbols", "resolve", "lex", "core", "syntax"]),
  graphify: new Set(["graphify", "resolve", "symbols"]),
  lint: new Set(["lint", "resolve", "symbols", "lex", "core", "syntax"]),
};

function packageOf(file) {
  const rel = relative(rootPath, file);
  return rel.split(sep)[0];
}

function importSpecifiers(source) {
  const specifiers = [];
  // Anchored to statement position so template literals like
  // `import "${path}"` in user-facing strings are not mistaken for imports.
  const pattern = /^\s*(?:import|export)\s[^;\n]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm;
  for (const match of source.matchAll(pattern)) {
    specifiers.push(match[1] ?? match[2]);
  }
  return specifiers;
}

test("pure core packages contain no IO, env or process access", () => {
  const banned = [/node:fs/, /node:child_process/, /node:os/, /process\.env/];
  const offenders = [];
  for (const file of allFiles) {
    if (!purePackages.includes(packageOf(file))) continue;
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
        // node: builtins are allowed (e.g. node:crypto for content hashes);
        // third-party specifiers are not — the core stays dependency-free.
        if (!specifier.startsWith("node:")) {
          violations.push(relative(rootPath, file) + " imports non-relative " + specifier);
        }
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
