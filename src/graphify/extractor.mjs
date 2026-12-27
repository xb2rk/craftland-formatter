/**
 * @fileoverview High-signal knowledge-graph extraction over a
 * WorkspaceIndex (pure: no disk IO — the service layer reads files and
 * builds the index; docs arrive as {name, content} data).
 *
 * Node/edge shapes are identical to v1 graphify output: module nodes,
 * contract event/type nodes and public function nodes (private `_` and
 * lifecycle helpers suppressed), imports edges for in-repo targets only,
 * subscribes/publishes edges around contract events, and cross-module
 * call edges for `Alias.Method(...)` (stdlib/noise calls suppressed).
 */

export const STOP_CALLS = new Set([
  "min", "max", "clamp", "abs", "floor", "ceil", "round", "sqrt", "pow",
  "tostring", "tonumber", "type", "assert", "print", "log", "format",
  "sizeof", "length", "new", "gettype", "isnil", "isvalid",
  "list", "map", "stdlib", "math", "table", "string", "vector3", "quaternion", "color",
]);

const LIFECYCLE = new Set(["OnAwake", "OnUpdate", "OnDestroy"]);

/** @param {string} str @returns {string} */
export function normalizeId(str) {
  return str.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
}

/** @param {string} repoRoot @param {string} absolutePath @returns {string} */
export function toRepoRelative(repoRoot, absolutePath) {
  const root = repoRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const abs = absolutePath.replace(/\\/g, "/");
  return abs.startsWith(root) ? abs.slice(root.length + 1) : abs;
}

/** @param {string} repoRelativePath @returns {string} */
export function stemOfRepoPath(repoRelativePath) {
  const withoutExt = repoRelativePath.replace(/\.[a-z0-9]+$/i, "");
  return normalizeId(withoutExt.replace(/[/\\]+/g, "_"));
}

/**
 * @param {string} relativePath
 * @returns {string} Architectural domain, e.g. `Systems/Inventory`.
 */
export function extractDomain(relativePath) {
  const normalized = relativePath.replace(/\\/g, "/");
  const match = normalized.match(/Assets\/Scripts\/([^/]+)(?:\/([^/]+))?/i);
  if (match) {
    const [, p1, p2] = match;
    if (p2 && !/\.(fcg|fcc)$/i.test(p2)) return `${p1}/${p2}`;
    return p1;
  }
  return "General";
}

/**
 * @param {string} relativePath @param {string} content
 * @returns {"server" | "client" | "shared"}
 */
export function extractPlatform(relativePath, content) {
  const lower = relativePath.toLowerCase();
  if (lower.includes("client_") || content.includes("[platform_client]")) return "client";
  if (lower.includes("server_") || content.includes("[platform_server]")) return "server";
  return "shared";
}

/** @param {string} name */
function fileLabel(name) {
  return name.replace(/\.[a-z0-9]+$/i, "");
}

/**
 * Extract the knowledge graph from an indexed workspace.
 * @param {import("../symbols/index.mjs").WorkspaceIndex} index
 * @param {{ repoRoot: string, docs?: { name: string, content: string }[] }} options
 * @returns {{ nodes: object[], edges: object[], hyperedges: [], input_tokens: 0, output_tokens: 0 }}
 */
export function extractGraph(index, options) {
  const repoRoot = options.repoRoot;
  const docs = options.docs ?? [];

  const nodes = new Map();
  const edges = new Map();
  const addNode = (node) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  };
  const addEdge = (edge) => {
    const key = `${edge.source}|${edge.target}|${edge.relation}`;
    if (!edges.has(key) && edge.source !== edge.target) edges.set(key, edge);
  };
  const mkNode = (partial) => ({
    file_type: "code",
    author: null,
    captured_at: null,
    contributor: null,
    source_url: null,
    ...partial,
  });
  const mkEdge = (partial) => ({
    confidence: "EXTRACTED",
    confidence_score: 1.0,
    weight: 1.0,
    ...partial,
  });

  const knownEvents = new Set();
  const contexts = new Map();

  // Phase 1: module nodes + contract events/types + public functions.
  for (const entry of index.entries.values()) {
    const relPath = toRepoRelative(repoRoot, entry.path);
    const moduleId = stemOfRepoPath(relPath);
    const label = fileLabel(entry.path.split(/[\\/]/).pop());
    const domain = extractDomain(relPath);
    const platform = extractPlatform(relPath, entry.source);
    contexts.set(entry.path, { moduleId, label, relPath, domain, platform, entry });

    addNode(mkNode({
      id: moduleId, label, source_file: relPath, source_location: null, domain, platform,
    }));

    const isEventContract = /CustomEvent\.fcc$/i.test(entry.path) || domain.toLowerCase().includes("contract");
    for (const sym of entry.symbols) {
      if (sym.kind === "EventListener" && isEventContract) {
        knownEvents.add(sym.name);
        const eventId = `event_${normalizeId(sym.name)}`;
        addNode(mkNode({
          id: eventId,
          label: `Event: ${sym.name}`,
          source_file: relPath,
          source_location: { line: sym.range.line, column: sym.range.column },
          domain: "Contracts/Event",
          platform: "shared",
        }));
        addEdge(mkEdge({
          source: moduleId, target: eventId, relation: "contains",
          source_file: relPath, source_location: { line: sym.range.line, column: sym.range.column },
        }));
      }
      if (sym.kind === "Tuple" || sym.kind === "Enum") {
        const typeId = `${moduleId}_${normalizeId(sym.name)}`;
        addNode(mkNode({
          id: typeId,
          label: `${sym.kind}: ${sym.name}`,
          source_file: relPath,
          source_location: { line: sym.range.line, column: sym.range.column },
          domain, platform,
        }));
        addEdge(mkEdge({
          source: moduleId, target: typeId, relation: "contains",
          source_file: relPath, source_location: { line: sym.range.line, column: sym.range.column },
        }));
      }
    }

    for (const member of entry.graphMembers) {
      if (member.kind !== "Function") continue;
      if (member.name.startsWith("_") || LIFECYCLE.has(member.name)) continue;
      const funcId = `${moduleId}_${normalizeId(member.name)}`;
      addNode(mkNode({
        id: funcId,
        label: `${label}.${member.name}`,
        source_file: relPath,
        source_location: { line: member.range.line, column: member.range.column },
        domain, platform,
      }));
      addEdge(mkEdge({
        source: moduleId, target: funcId, relation: "contains",
        source_file: relPath, source_location: { line: member.range.line, column: member.range.column },
      }));
    }
  }

  // Phase 2: imports, subscriptions, event publishes, cross-module calls.
  for (const [filePath, ctx] of contexts) {
    const { moduleId, relPath, entry } = ctx;
    const aliasMap = new Map();

    for (const imp of entry.imports) {
      const resolved = index.resolveImport(filePath, imp);
      if (!resolved) continue;
      const relTarget = toRepoRelative(repoRoot, resolved);
      if (!relTarget.startsWith("Assets/Scripts/")) continue;
      const targetCtx = contexts.get(resolved);
      if (!targetCtx) continue;
      aliasMap.set(imp.alias, targetCtx.moduleId);
      addEdge(mkEdge({
        source: moduleId, target: targetCtx.moduleId, relation: "imports",
        source_file: relPath, source_location: { line: imp.range.line, column: imp.range.column },
      }));
    }

    for (const member of entry.graphMembers) {
      if (member.kind === "EventListener" && knownEvents.has(member.name)) {
        addEdge(mkEdge({
          source: moduleId, target: `event_${normalizeId(member.name)}`, relation: "subscribes",
          source_file: relPath, source_location: { line: member.range.line, column: member.range.column },
        }));
      }
    }

    if (!entry.unit) continue;
    const syntax = entry.unit.tokens.filter((t) => t.channel === "syntax");

    for (let i = 0; i < syntax.length; i += 1) {
      const token = syntax[i];
      if (knownEvents.has(token.text) && syntax[i - 1]?.text !== "event") {
        addEdge(mkEdge({
          source: moduleId, target: `event_${normalizeId(token.text)}`, relation: "publishes",
          source_file: relPath, source_location: { line: token.line, column: token.column },
        }));
      }
      // Cross-module call: Alias "." Method "("
      if (token.text === "." && syntax[i + 2]?.text === "(") {
        const alias = syntax[i - 1]?.text;
        const method = syntax[i + 1]?.text;
        const targetModule = alias ? aliasMap.get(alias) : undefined;
        if (!targetModule || !method) continue;
        const at = { line: syntax[i - 1].line, column: syntax[i - 1].column };
        if (knownEvents.has(method)) {
          addEdge(mkEdge({
            source: moduleId, target: `event_${normalizeId(method)}`, relation: "publishes",
            source_file: relPath, source_location: at,
          }));
        } else if (!STOP_CALLS.has(method.toLowerCase()) && !method.startsWith("_")) {
          const targetFuncId = `${targetModule}_${normalizeId(method)}`;
          addEdge(mkEdge({
            source: moduleId,
            target: nodes.has(targetFuncId) ? targetFuncId : targetModule,
            relation: "calls",
            source_file: relPath, source_location: at,
          }));
        }
      }
    }
  }

  // Phase 3: doc anchoring (docs supplied as data by the service layer).
  for (const doc of docs) {
    const docId = `doc_${normalizeId(doc.name)}`;
    addNode(mkNode({
      id: docId, label: doc.name, file_type: "document",
      source_file: doc.name, source_location: null,
      domain: "Documentation", platform: "shared",
    }));
    for (const ctx of contexts.values()) {
      if (doc.content.includes(ctx.label)) {
        addEdge(mkEdge({
          source: docId, target: ctx.moduleId, relation: "specifies",
          source_file: doc.name, source_location: null,
        }));
      }
    }
  }

  return {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    hyperedges: [],
    input_tokens: 0,
    output_tokens: 0,
  };
}
