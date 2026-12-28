import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import test from "node:test";

import { computeRangeEdits, formatSource, lexSource, parseSource } from "../src/index.mjs";
import { targetCorpus } from "./corpus.mjs";

/**
 * Stable token signature aligned with formatSource self-check:
 * ignore layout-only trailing commas before )/} (the printer may add/remove them).
 * @param {string} source
 */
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

/** @param {{kind:string,text:string}[]} tokens */
function tokenMultiset(tokens) {
  return tokens.map((t) => `${t.kind}\0${t.text}`).sort();
}

/** @param {string} path */
function kindFor(path) {
  return extname(path).slice(1).toLowerCase() === "fcc" ? "fcc" : "fcg";
}

function applyEdits(source, edits) {
  let out = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.newText + out.slice(edit.end);
  }
  return out;
}

const corpus = targetCorpus();

test("corpus: has at least fixture samples", () => {
  assert.ok(corpus.length > 0, "expected at least one corpus file");
});

test("corpus correctness: format is idempotent, reparses, and preserves stable tokens", async (t) => {
  for (const file of corpus) {
    const name = file.replace(/\\/g, "/");
    await t.test(name, () => {
      const source = readFileSync(file, "utf8");
      const kind = kindFor(file);

      const once = formatSource(source, kind);
      assert.notEqual(
        once.output,
        null,
        `format returned null for ${name}: ${JSON.stringify(once.diagnostics)}`,
      );

      const reparsed = parseSource(once.output, kind);
      assert.deepEqual(
        (reparsed.diagnostics ?? []).map((d) => d.message),
        [],
        `formatted output did not parse for ${name}`,
      );

      const twice = formatSource(once.output, kind);
      assert.notEqual(twice.output, null, `second format returned null for ${name}: ${JSON.stringify(twice.diagnostics)}`);
      assert.equal(twice.output, once.output, `not idempotent for ${name}`);

      // Token multiset must be preserved (allows intentional import reordering,
      // but catches lost/changed/duplicated tokens).
      assert.deepEqual(
        tokenMultiset(stableTokens(once.output)),
        tokenMultiset(stableTokens(source)),
        `token multiset mismatch for ${name}`,
      );

      // When no import sort is requested, token order must also be preserved.
      const noSort = formatSource(source, kind, { "imports.sort": false });
      if (noSort.output !== null) {
        assert.deepEqual(
          stableTokens(noSort.output),
          stableTokens(source),
          `ordered token mismatch (imports.sort=false) for ${name}`,
        );
      }
    });
  }
});

test("corpus correctness: range formatting parses and converges to full format", async (t) => {
  for (const file of corpus) {
    const name = file.replace(/\\/g, "/");
    await t.test(name, () => {
      const source = readFileSync(file, "utf8");
      const kind = kindFor(file);
      const full = formatSource(source, kind);
      assert.notEqual(full.output, null, `format returned null for ${name}`);

      const ranges = [
        { start: 0, end: source.length }, // whole file
        { start: 0, end: Math.min(source.length, 1) }, // start anchor
      ];
      if (source.length > 40) {
        const mid = Math.floor(source.length / 2);
        ranges.push({ start: mid, end: Math.min(source.length, mid + 40) }); // middle window
      }

      for (const range of ranges) {
        const res = computeRangeEdits(source, kind, range);
        assert.deepEqual(res.diagnostics, [], `range diagnostics for ${name} @${range.start}-${range.end}`);
        const applied = applyEdits(source, res.edits);

        // Applied result must parse.
        const parsed = parseSource(applied, kind);
        assert.deepEqual(
          (parsed.diagnostics ?? []).map((d) => d.message),
          [],
          `range-applied output did not parse for ${name} @${range.start}-${range.end}`,
        );

        // Applying range edits must converge to the canonical full format.
        const formattedApplied = formatSource(applied, kind);
        assert.notEqual(formattedApplied.output, null, `reformat after range failed for ${name}`);
        assert.equal(
          formattedApplied.output,
          full.output,
          `range result does not converge to full format for ${name} @${range.start}-${range.end}`,
        );

        // Full reformat is idempotent.
        const formattedApplied2 = formatSource(formattedApplied.output, kind);
        assert.equal(formattedApplied2.output, formattedApplied.output, `post-range format not idempotent for ${name}`);
      }

      // Full-range edit application should reproduce full format exactly.
      const fullRange = computeRangeEdits(source, kind, { start: 0, end: source.length });
      assert.deepEqual(fullRange.diagnostics, []);
      const fullApplied = applyEdits(source, fullRange.edits);
      assert.equal(fullApplied, full.output, `full range result differs from formatSource for ${name}`);

      // A clean source produces no edits.
      const clean = computeRangeEdits(full.output, kind, { start: 0, end: full.output.length });
      assert.deepEqual(clean.edits, [], `clean source should produce no edits for ${name}`);
      assert.deepEqual(clean.diagnostics, []);
    });
  }
});