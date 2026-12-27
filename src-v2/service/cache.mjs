/**
 * @fileoverview Persistent format cache for CLI executions: clean-file
 * entries keyed by absolute path, validated by config hash plus either
 * metadata (size + mtime) or content hashing.
 */

import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MTIME_TOLERANCE_MS = 1;

/** @param {Buffer | string} content @returns {string} */
export function hashContent(content) {
  return createHash("sha1").update(content).digest("hex");
}

/** @param {Record<string, unknown>} leaves @returns {string} */
export function hashConfigLeaves(leaves) {
  const sortedKeys = Object.keys(leaves ?? {}).sort();
  const normalized = {};
  for (const key of sortedKeys) normalized[key] = leaves[key];
  return createHash("sha1").update(JSON.stringify(normalized)).digest("hex");
}

function packageVersion() {
  for (const rel of ["../../package.json", "../package.json"]) {
    try {
      return JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), "utf8")).version;
    } catch {
      // try next layout (src-v2/service vs src/service after cutover)
    }
  }
  return "0.0.0";
}

export class FormatCache {
  /**
   * @param {string} cachePath @param {"metadata" | "content"} [strategy]
   * @param {string} [version]
   */
  constructor(cachePath, strategy = "metadata", version = "0.0.0") {
    this.cachePath = resolve(cachePath);
    this.strategy = strategy;
    this.version = version;
    this.entries = new Map();
    this.dirty = false;
  }

  /**
   * @param {string} cachePath
   * @param {{ strategy?: "metadata" | "content", version?: string }} [options]
   * @returns {FormatCache}
   */
  static load(cachePath, options = {}) {
    const strategy = options.strategy ?? "metadata";
    const absolutePath = resolve(cachePath);
    const cache = new FormatCache(absolutePath, strategy, options.version ?? packageVersion());
    if (!fs.existsSync(absolutePath)) return cache;
    try {
      const parsed = JSON.parse(fs.readFileSync(absolutePath, "utf8"));
      if (!parsed || parsed.version !== cache.version || typeof parsed.entries !== "object") {
        return cache;
      }
      for (const [filePath, entry] of Object.entries(parsed.entries)) {
        if (entry && typeof entry.size === "number" && typeof entry.mtimeMs === "number" &&
            typeof entry.hash === "string" && typeof entry.configHash === "string") {
          cache.entries.set(filePath, entry);
        }
      }
    } catch {
      // Corrupt cache starts fresh without crashing.
    }
    return cache;
  }

  /**
   * @param {string} filePath @param {Record<string, unknown>} leaves
   * @param {Buffer} [currentBuffer]
   * @returns {boolean}
   */
  isHit(filePath, leaves, currentBuffer) {
    const normalizedPath = resolve(filePath);
    const entry = this.entries.get(normalizedPath);
    if (!entry) return false;
    if (entry.configHash !== hashConfigLeaves(leaves)) return false;

    let stats;
    try {
      stats = fs.statSync(normalizedPath);
    } catch {
      return false;
    }
    if (this.strategy === "metadata") {
      if (stats.size === entry.size && Math.abs(stats.mtimeMs - entry.mtimeMs) < MTIME_TOLERANCE_MS) {
        return true;
      }
    }
    try {
      const bytes = currentBuffer ?? fs.readFileSync(normalizedPath);
      if (entry.hash === hashContent(bytes)) {
        entry.size = stats.size;
        entry.mtimeMs = stats.mtimeMs;
        this.dirty = true;
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  /**
   * @param {string} filePath @param {Record<string, unknown>} leaves
   * @param {Buffer} contentBytes @param {fs.Stats} [stats]
   */
  set(filePath, leaves, contentBytes, stats) {
    const normalizedPath = resolve(filePath);
    let fileStats = stats;
    if (!fileStats) {
      try {
        fileStats = fs.statSync(normalizedPath);
      } catch {
        fileStats = { size: contentBytes.length, mtimeMs: Date.now() };
      }
    }
    this.entries.set(normalizedPath, {
      size: fileStats.size,
      mtimeMs: fileStats.mtimeMs,
      hash: hashContent(contentBytes),
      configHash: hashConfigLeaves(leaves),
    });
    this.dirty = true;
  }

  /** @param {string} filePath */
  delete(filePath) {
    if (this.entries.delete(resolve(filePath))) this.dirty = true;
  }

  prune() {
    for (const filePath of this.entries.keys()) {
      if (!fs.existsSync(filePath)) {
        this.entries.delete(filePath);
        this.dirty = true;
      }
    }
  }

  save() {
    if (!this.dirty) return;
    const parent = dirname(this.cachePath);
    const temporary = join(parent, `.${basename(this.cachePath)}.${randomUUID()}.tmp`);
    const payload = {
      version: this.version,
      strategy: this.strategy,
      entries: Object.fromEntries(this.entries),
    };
    try {
      fs.mkdirSync(parent, { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(payload, null, 2) + "\n", "utf8");
      fs.renameSync(temporary, this.cachePath);
      this.dirty = false;
    } catch {
      if (fs.existsSync(temporary)) {
        try {
          fs.unlinkSync(temporary);
        } catch {
          // Ignore unlink errors.
        }
      }
    }
  }
}
