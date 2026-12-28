/** Copy the runtime core needed by the VS Code adapter (whole src tree). */

import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const extensionRoot = join(packageRoot, "extension");
const defaultOutput = join(extensionRoot, "dist");
const SOURCE_DIR = "src";

/** Files deliberately excluded from the extension bundle. */
const EXCLUDED = new Set(["service/cli.mjs"]);

const USER_FILES = Object.freeze([
  ["schema.json", "fcfmt.schema.json"],
  ["docs/CONFIG_REFERENCE.md", "docs/CONFIG_REFERENCE.md"],
  ["docs/STYLE_GUIDE.md", "docs/STYLE_GUIDE.md"],
  ["docs/TROUBLESHOOTING.md", "docs/TROUBLESHOOTING.md"],
  ["docs/LINTING.md", "docs/LINTING.md"],
  ["docs/LSP.md", "docs/LSP.md"],
  ["CHANGELOG.md", "docs/CHANGELOG.md"],
]);

/** Every .mjs under the source tree, sorted, minus explicit exclusions. */
export function listCoreFiles() {
  const root = join(packageRoot, SOURCE_DIR);
  const files = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith(".mjs")) {
        const rel = relative(root, full).split(sep).join("/");
        if (!EXCLUDED.has(rel)) files.push(rel);
      }
    }
  };
  visit(root);
  return files.sort();
}

/**
 * Copy the host .cjs sources + user docs + the walked runtime core into output.
 * Walking (instead of a hand-kept file list) keeps the bundle boundary
 * from going stale when packages are added or split.
 * @param {string} outputDirectory
 * @returns {string[]} relative paths written, host sources first
 */
export function copyExtensionRuntime(outputDirectory) {
  const output = resolve(outputDirectory);

  if (existsSync(output) && lstatSync(output).isSymbolicLink()) {
    throw new Error("Extension output cannot be a symbolic link");
  }

  mkdirSync(output, { recursive: true });
  // Host sources: every .cjs under extension/src, preserving layout
  // (extension.cjs at the bundle root, helper modules beside it).
  const hostFiles = [];
  const visitHost = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visitHost(full);
      else if (entry.name.endsWith(".cjs")) hostFiles.push(relative(join(extensionRoot, "src"), full));
    }
  };
  visitHost(join(extensionRoot, "src"));
  hostFiles.sort();
  for (const relativePath of hostFiles) {
    const target = join(output, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(extensionRoot, "src", relativePath), target);
  }
  for (const [sourcePath, targetPath] of USER_FILES) {
    const target = join(output, targetPath);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(packageRoot, sourcePath), target);
  }

  const coreFiles = listCoreFiles();
  for (const relativePath of coreFiles) {
    const source = join(packageRoot, SOURCE_DIR, relativePath);
    const target = join(output, "core", relativePath);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }

  return [...hostFiles.map((file) => file.split(sep).join("/")),
    ...USER_FILES.map(([, target]) => target),
    ...coreFiles.map((file) => "core/" + file)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (dirname(defaultOutput) !== extensionRoot ||
      relative(extensionRoot, defaultOutput).split(sep).join("/") !== "dist") {
    throw new Error("Unexpected extension build target");
  }

  if (existsSync(defaultOutput) && lstatSync(defaultOutput).isSymbolicLink()) {
    throw new Error("Extension build target cannot be a symbolic link");
  }

  rmSync(defaultOutput, { recursive: true, force: true });
  const files = copyExtensionRuntime(defaultOutput);
  process.stdout.write("Built FC Format extension runtime (" + files.length + " files)\n");
}
