#!/usr/bin/env node
/**
 * Run corpus correctness checks (idempotent + parse + token multiset + range convergence)
 * over FC files from args, directories, or FC_CORPUS_DIR.
 *
 * Usage:
 *   node scripts/check-corpus.mjs [file|dir ...]
 *   FC_CORPUS_DIR=/path/to/project node scripts/check-corpus.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";

import { computeRangeEdits, formatSource, lexSource, parseSource } from "../src/index.mjs";

function collectFcFiles(root) {
  if (!root || !existsSync(root)) return [];
  const st = statSync(root);
  if (st.isFile()) return [".fcc", ".fcg"].includes(extname(root).toLowerCase()) ? [resolve(root)] : [];
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const p = resolve(root, entry.name);
    if (entry.isDirectory()) files.push(...collectFcFiles(p));
    else if (entry.isFile() && [".fcc", ".fcg"].includes(extname(entry.name).toLowerCase())) files.push(p);
  }
  return files.sort();
}

function stableTokens(source) {
  const lexed = lexSource(source);
  const syntax = lexed.tokens.filter((token) => token.channel === "syntax");
  return syntax
    .filter((token, index) => {
      const next = syntax[index + 1];
      return !(token.text === "," && (next?.text === ")" || next?.text === "}"));
    })
    .map((token) => ({ kind: token.kind, text: token.text }));
}
function tokenMultiset(tokens) { return tokens.map((t) => `${t.kind}\0${t.text}`).sort(); }
function kindFor(path) { return extname(path).slice(1).toLowerCase() === "fcc" ? "fcc" : "fcg"; }
function applyEdits(source, edits) {
  let out = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.newText + out.slice(edit.end);
  return out;
}

const inputs = process.argv.slice(2);
const roots = inputs.length > 0 ? inputs : (process.env.FC_CORPUS_DIR ? [process.env.FC_CORPUS_DIR] : []);
if (roots.length === 0) {
  console.error("Usage: node scripts/check-corpus.mjs <file|dir...>  (or set FC_CORPUS_DIR)");
  process.exit(2);
}
const files = [...new Set(roots.flatMap((r) => collectFcFiles(resolve(r))))];
if (files.length === 0) {
  console.error("No .fcg/.fcc files found.");
  process.exit(2);
}

let ok = 0;
let failed = 0;
const failures = [];

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const kind = kindFor(file);
  const problems = [];
  try {
    const once = formatSource(source, kind);
    if (once.output === null) {
      problems.push(`format returned null: ${once.diagnostics?.[0]?.message ?? "unknown"}`);
    } else {
      const reparsed = parseSource(once.output, kind);
      if ((reparsed.diagnostics ?? []).length > 0) problems.push(`reparse diagnostics: ${reparsed.diagnostics[0].message}`);
      const twice = formatSource(once.output, kind);
      if (twice.output === null) problems.push(`second format returned null: ${twice.diagnostics?.[0]?.message ?? "unknown"}`);
      else if (twice.output !== once.output) problems.push("not idempotent");
      if (JSON.stringify(tokenMultiset(stableTokens(once.output))) !== JSON.stringify(tokenMultiset(stableTokens(source)))) {
        problems.push("token multiset mismatch");
      }
      const noSort = formatSource(source, kind, { "imports.sort": false });
      if (noSort.output !== null && JSON.stringify(stableTokens(noSort.output)) !== JSON.stringify(stableTokens(source))) {
        problems.push("ordered token mismatch (imports.sort=false)");
      }
      // range stability smoke
      if (source.length > 40) {
        const mid = Math.floor(source.length / 2);
        const res = computeRangeEdits(source, kind, { start: mid, end: Math.min(source.length, mid + 40) });
        if (res.diagnostics?.length) problems.push(`range diagnostics: ${res.diagnostics[0].message}`);
        else {
          const applied = applyEdits(source, res.edits);
          const p = parseSource(applied, kind);
          if ((p.diagnostics ?? []).length > 0) problems.push(`range result parse error: ${p.diagnostics[0].message}`);
        }
      }
    }
  } catch (err) {
    problems.push(`exception: ${err?.message ?? String(err)}`);
  }

  if (problems.length === 0) {
    ok++;
    console.log(`OK  ${file}`);
  } else {
    failed++;
    failures.push({ file, problems });
    console.log(`FAIL ${file}`);
    for (const p of problems) console.log(`  - ${p}`);
  }
}

console.log(`\nCorpus check: ${ok} ok, ${failed} failed, ${files.length} total`);
if (failed > 0) process.exit(1);
