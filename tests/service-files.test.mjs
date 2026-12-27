import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { collectSourceFiles } from "../src/service/files.mjs";

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fcfmt-files-"));
}

test("collectSourceFiles skips dotdirs/node_modules and respects root .gitignore/.fcfmtignore", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, "ignored"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.fcg"), "graph A {}\n");
  fs.writeFileSync(path.join(root, "src", "b.fcc"), "component C {}\n");
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "x.fcg"), "graph X {}\n");
  fs.writeFileSync(path.join(root, ".git", "y.fcg"), "graph Y {}\n");
  fs.writeFileSync(path.join(root, "ignored", "z.fcg"), "graph Z {}\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored/\n");

  const files = collectSourceFiles(root).map((f) => path.relative(root, f).replace(/\\/g, "/"));
  assert.deepEqual(files, ["src/a.fcg", "src/b.fcc"]);
});

test("collectSourceFiles can disable ignore handling", () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "ignored"), { recursive: true });
  fs.writeFileSync(path.join(root, "ignored", "z.fcg"), "graph Z {}\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored/\n");

  const files = collectSourceFiles(root, { respectIgnore: false }).map((f) => path.relative(root, f).replace(/\\/g, "/"));
  assert.deepEqual(files, ["ignored/z.fcg"]);
});
