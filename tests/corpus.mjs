import { existsSync, readdirSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadExtensionOracle } from "../src/grammar/extension-oracle.mjs";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const fixturesRoot = join(packageRoot, "tests", "fixtures");

/**
 * The pinned Craftland extension bundle only exists on machines with a
 * Studio install (headless CI has neither the extension nor
 * FC_GRAMMAR_BUNDLE). A missing bundle must degrade to "oracle tests
 * skipped", not crash the whole test file at import time; a present but
 * mismatched bundle (hash/shape drift) stays a hard error.
 */
let extensionRoot = null;
try {
  extensionRoot = dirname(dirname(loadExtensionOracle().path));
} catch (err) {
  if (!/is not installed|not found|Set FC_GRAMMAR_BUNDLE/.test(err.message)) {
    throw err;
  }
}

/** True when the pinned extension bundle is available on this machine. */
export const hasExtensionOracle = extensionRoot !== null;

const roots = [
  fixturesRoot,
  extensionRoot ? join(extensionRoot, "library", "release") : null,
  process.env.FC_CORPUS_DIR ? resolve(process.env.FC_CORPUS_DIR) : null,
].filter(Boolean);

/** Walk only FC source files. */
function collectFcFiles(root) {
  if (!root || !existsSync(root)) {
    return [];
  }

  const files = [];

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);

    if (entry.isDirectory()) {
      files.push(...collectFcFiles(path));
    } else if (entry.isFile() && [".fcc", ".fcg"].includes(extname(entry.name).toLowerCase())) {
      files.push(path);
    }
  }

  return files.sort();
}

export function targetCorpus() {
  return [...new Set(roots.flatMap(collectFcFiles))];
}
