#!/usr/bin/env node
/**
 * @fileoverview Stdio LSP server for FC (.fcg/.fcc).
 *
 * Safe default: formatting/rangeFormatting/diagnostics/codeAction/symbols on;
 * conflict-prone capabilities (completion/definition/hover/signature/references/rename) off.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { FcLspServer, createLspConnection, resolveCapabilities } from "../src/service/lsp.mjs";

function loadConfig(configPath) {
  if (!configPath) return {};
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`LSP config not found: ${resolved}`);
  }
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("LSP config must be a JSON object");
  }
  return raw;
}

function findDefaultConfig(cwd) {
  for (const name of [".fc-lsp.json", "fc-lsp.json"]) {
    const full = path.join(cwd, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function applyProfile(caps, profile) {
  if (!profile || profile === "safe") return;
  if (profile === "nvim") {
    Object.assign(caps, { definition: true, hover: true, completion: true, signatureHelp: true, workspaceSymbol: true, documentSymbol: true, foldingRange: true, documentLink: true });
    return;
  }
  if (profile === "full") {
    Object.assign(caps, { definition: true, hover: true, completion: true, signatureHelp: true, workspaceSymbol: true, documentSymbol: true, foldingRange: true, documentLink: true, references: true, rename: true });
    return;
  }
  throw new Error(`Unknown profile: ${profile}`);
}

function parseArgs(argv, cwd = process.cwd()) {
  const caps = {};
  let configPath = null;
  let configExplicit = false;

  // first pass: config path
  for (const arg of argv) {
    if (arg.startsWith("--config=")) { configPath = arg.slice("--config=".length); configExplicit = true; }
  }
  if (!configPath) configPath = findDefaultConfig(cwd);

  let fileConfig = {};
  if (configPath && (configExplicit || fs.existsSync(configPath))) {
    fileConfig = loadConfig(configPath);
  }

  if (fileConfig.profile) applyProfile(caps, String(fileConfig.profile));
  if (fileConfig.capabilities && typeof fileConfig.capabilities === "object") {
    Object.assign(caps, fileConfig.capabilities);
  }

  let printConfig = false;
  for (const arg of argv) {
    if (arg === "--print-config") { printConfig = true; continue; }
    if (arg === "--help" || arg === "-h") {
      console.log(`Usage: fc-lsp [--stdio] [--config=path] [--profile=safe|nvim|full] [--print-config] [--enable=cap1,cap2] [--disable=cap1,cap2]

Profiles:
  safe   (default) formatting/diagnostics/codeAction/symbols on; conflict-prone caps off
  nvim   enables definition,hover,completion,signatureHelp,workspaceSymbol (references/rename remain off)
  full   enables all caps including references/rename (rename/references remain fail-closed when ambiguous)

Config:
  --config=path   JSON config file. Default: .fc-lsp.json in cwd (if present)
  Config shape: { "profile": "nvim", "capabilities": { "hover": true, "rename": false } }

Capabilities: formatting, rangeFormatting, diagnostics, codeAction, documentSymbol, foldingRange, documentLink, workspaceSymbol, completion, definition, hover, signatureHelp, references, rename`);
      process.exit(0);
    }
    if (arg.startsWith("--config=")) {
      // handled
    } else if (arg.startsWith("--profile=")) {
      applyProfile(caps, arg.slice("--profile=".length));
    } else if (arg.startsWith("--enable=")) {
      for (const name of arg.slice("--enable=".length).split(",").map((s) => s.trim()).filter(Boolean)) caps[name] = true;
    } else if (arg.startsWith("--disable=")) {
      for (const name of arg.slice("--disable=".length).split(",").map((s) => s.trim()).filter(Boolean)) caps[name] = false;
    } else if (arg === "--stdio") {
      // default transport
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }
  const resolved = resolveCapabilities(caps);
  return { capabilities: resolved, configPath, printConfig };
}

const parsed = parseArgs(process.argv.slice(2));
if (parsed.printConfig) {
  console.log(JSON.stringify({ configPath: parsed.configPath, capabilities: parsed.capabilities }, null, 2));
  process.exit(0);
}
const capabilities = parsed.capabilities;
const server = new FcLspServer({ capabilities });
createLspConnection(server, process.stdin, process.stdout);
