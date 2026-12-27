#!/usr/bin/env node
/**
 * Corpus-level formatter benchmark (wall-clock). Formats every .fcg/.fcc
 * file under a directory and reports total/median/p95/min/max.
 *
 * Usage:
 *   node scripts/bench-corpus.mjs <dir> [repetitions]
 *   node scripts/bench-corpus.mjs <dir> [repetitions] --json
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { formatSource } from "../src/format/format.mjs";

function collect(dir) {
  const out = [];
  const stack = [resolve(dir)];
  while (stack.length > 0) {
    const cur = stack.pop();
    let st;
    try { st = statSync(cur); } catch { continue; }
    if (st.isFile()) {
      if (/\.(fcg|fcc)$/i.test(cur)) out.push(cur);
      continue;
    }
    let entries = [];
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git" || e.name.startsWith(".")) continue;
      stack.push(join(cur, e.name));
    }
  }
  out.sort();
  return out;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function percentile(values, p) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

const args = process.argv.slice(2);
const json = args.includes("--json");
const positional = args.filter((a) => a !== "--json");
const dir = positional[0];
const repetitions = Number(positional[1] ?? 3);
if (!dir || !Number.isInteger(repetitions) || repetitions < 1) {
  console.error("Usage: node scripts/bench-corpus.mjs <dir> [repetitions] [--json]");
  process.exit(2);
}

const files = collect(dir);
if (files.length === 0) {
  console.error("No .fcg/.fcc files found under " + dir);
  process.exit(2);
}

const sources = files.map((file) => ({ file, kind: extname(file).slice(1).toLowerCase(), source: readFileSync(file, "utf8") }));

// Warmup (compile/JIT) on a subset.
for (let i = 0; i < Math.min(sources.length, 20); i++) {
  formatSource(sources[i].source, sources[i].kind);
}

const perFileMs = [];
let failures = 0;
let totalBytes = 0;
for (const item of sources) {
  totalBytes += Buffer.byteLength(item.source);
  const times = [];
  let last = null;
  for (let r = 0; r < repetitions; r++) {
    const t0 = performance.now();
    last = formatSource(item.source, item.kind);
    times.push(performance.now() - t0);
  }
  if (!last || last.output === null) failures += 1;
  perFileMs.push(median(times));
}

const totalMs = perFileMs.reduce((a, b) => a + b, 0);
const result = {
  dir: resolve(dir),
  files: sources.length,
  failures,
  repetitions,
  totalBytes,
  totalMs: Number(totalMs.toFixed(2)),
  medianMs: Number(median(perFileMs).toFixed(3)),
  p95Ms: Number(percentile(perFileMs, 95).toFixed(3)),
  minMs: Number(Math.min(...perFileMs).toFixed(3)),
  maxMs: Number(Math.max(...perFileMs).toFixed(3)),
  node: process.version,
  platform: process.platform,
};

if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`files=${result.files} failures=${result.failures} reps=${result.repetitions} totalMs=${result.totalMs} medianMs=${result.medianMs} p95Ms=${result.p95Ms} minMs=${result.minMs} maxMs=${result.maxMs} bytes=${result.totalBytes}`);
}
