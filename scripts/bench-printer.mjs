#!/usr/bin/env node
/**
 * @fileoverview Benchmark FC formatter/parser on one file or a corpus directory.
 *
 * Usage:
 *   node scripts/bench-printer.mjs <file.fcg|file.fcc> [repetitions]
 *   node scripts/bench-printer.mjs --corpus <dir|file> [repetitions]
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { formatSource, lexSource, parseSource } from "../src/index.mjs";

const defaultFixture = fileURLToPath(new URL("../tests/fixtures/big_math.fcg", import.meta.url));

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

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function benchOne(path, repetitions) {
  const kind = extname(path).slice(1).toLowerCase();
  const source = readFileSync(path, "utf8");
  const warmup = formatSource(source, kind);
  if (warmup.output === null) {
    return { path, error: warmup.diagnostics[0]?.message ?? "format refused" };
  }
  const totalMs = [];
  const parseMs = [];
  for (let i = 0; i < repetitions; i += 1) {
    const t0 = performance.now();
    lexSource(source, kind);
    parseSource(source, kind);
    const t1 = performance.now();
    const result = formatSource(source, kind);
    const t2 = performance.now();
    parseMs.push(t1 - t0);
    totalMs.push(t2 - t0);
    if (result.output !== warmup.output) {
      return { path, error: "non-deterministic output" };
    }
  }
  return {
    path,
    inputBytes: Buffer.byteLength(source),
    outputBytes: Buffer.byteLength(warmup.output),
    repetitions,
    medianMs: Number(median(totalMs).toFixed(2)),
    minMs: Number(Math.min(...totalMs).toFixed(2)),
    maxMs: Number(Math.max(...totalMs).toFixed(2)),
    parseMedianMs: Number(median(parseMs).toFixed(2)),
  };
}

const argv = process.argv.slice(2);
const corpusMode = argv.includes("--corpus");
const args = argv.filter((a) => a !== "--corpus");
const input = args[0] ?? defaultFixture;
const repetitions = Number(args[1] ?? 5);
if (!Number.isInteger(repetitions) || repetitions < 1) {
  throw new Error("Usage: node scripts/bench-printer.mjs [--corpus] <file|dir> [repetitions]");
}

if (corpusMode || (existsSync(resolve(input)) && statSync(resolve(input)).isDirectory())) {
  const files = collectFcFiles(resolve(input));
  if (files.length === 0) throw new Error(`No .fcg/.fcc files found in ${input}`);
  const results = files.map((f) => benchOne(f, repetitions));
  const ok = results.filter((r) => !r.error);
  const failed = results.filter((r) => r.error);
  const totalInput = ok.reduce((s, r) => s + r.inputBytes, 0);
  const totalMedian = ok.reduce((s, r) => s + r.medianMs, 0);
  const hotspots = [...ok].sort((a, b) => b.medianMs - a.medianMs).slice(0, 10).map((r) => ({
    path: r.path, medianMs: r.medianMs, parseMedianMs: r.parseMedianMs, inputBytes: r.inputBytes,
  }));
  console.log(JSON.stringify({
    mode: "corpus",
    files: files.length,
    ok: ok.length,
    failed: failed.length,
    repetitions,
    totalInputBytes: totalInput,
    totalMedianMs: Number(totalMedian.toFixed(2)),
    hotspots,
    failures: failed,
  }, null, 2));
} else {
  console.log(JSON.stringify(benchOne(resolve(input), repetitions), null, 2));
}
