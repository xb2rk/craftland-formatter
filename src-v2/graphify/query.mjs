/**
 * @fileoverview Blast-radius queries over a graphify extraction:
 * reverse-only dependency traversal with hub suppression, Tarjan SCC
 * cycle detection on import edges, and event-bus cascades. Logic and
 * output shape ported from v1 (pure already).
 */

import { normalizeId } from "./extractor.mjs";

const DEFAULT_HUB_THRESHOLD = 20;

/**
 * Tarjan SCC over 'imports' adjacency.
 * @param {Map<string, string[]>} importAdj
 * @param {string[]} nodeIds
 * @returns {Map<string, string[]>} Node -> other members of its cycle.
 */
export function computeCircularCycles(importAdj, nodeIds) {
  let index = 0;
  const indices = new Map();
  const lowlinks = new Map();
  const onStack = new Map();
  const stack = [];
  const cycleMap = new Map();

  function strongConnect(u) {
    indices.set(u, index);
    lowlinks.set(u, index);
    index += 1;
    stack.push(u);
    onStack.set(u, true);

    for (const v of importAdj.get(u) || []) {
      if (!indices.has(v)) {
        strongConnect(v);
        lowlinks.set(u, Math.min(lowlinks.get(u), lowlinks.get(v)));
      } else if (onStack.get(v)) {
        lowlinks.set(u, Math.min(lowlinks.get(u), indices.get(v)));
      }
    }

    if (lowlinks.get(u) === indices.get(u)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.set(w, false);
        scc.push(w);
      } while (w !== u);
      if (scc.length > 1) {
        for (const node of scc) {
          cycleMap.set(node, scc.filter((n) => n !== node));
        }
      }
    }
  }

  for (const id of nodeIds) {
    if (!indices.has(id)) strongConnect(id);
  }
  return cycleMap;
}

/**
 * Impact analysis for modifying a target symbol or file.
 * @param {{ nodes: object[], edges: object[] }} extraction
 * @param {string} queryStr
 * @param {{ hubThreshold?: number, maxDepth?: number }} [options]
 * @returns {object}
 */
export function queryBlastRadius(extraction, queryStr, options = {}) {
  const hubThreshold = options.hubThreshold ?? DEFAULT_HUB_THRESHOLD;
  const maxDepth = options.maxDepth ?? 2;
  const { nodes, edges } = extraction;

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const incoming = new Map();
  const outgoing = new Map();
  const importAdj = new Map();
  const inDegree = new Map();

  for (const e of edges) {
    if (!incoming.has(e.target)) incoming.set(e.target, []);
    incoming.get(e.target).push(e);
    if (!outgoing.has(e.source)) outgoing.set(e.source, []);
    outgoing.get(e.source).push(e);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
    if (e.relation === "imports") {
      if (!importAdj.has(e.source)) importAdj.set(e.source, []);
      importAdj.get(e.source).push(e.target);
    }
  }

  const codeNodeIds = nodes.filter((n) => n.file_type === "code").map((n) => n.id);
  const cycleMap = computeCircularCycles(importAdj, codeNodeIds);

  const normQuery = normalizeId(queryStr);
  const lowerQuery = queryStr.toLowerCase();

  const exactMatches = nodes.filter((n) =>
    n.id === normQuery ||
    n.label.toLowerCase() === lowerQuery ||
    n.source_file.toLowerCase() === lowerQuery ||
    n.source_file.toLowerCase().endsWith("/" + lowerQuery) ||
    n.source_file.toLowerCase().endsWith("\\" + lowerQuery));

  if (exactMatches.length === 1) return runAnalysisForTarget(exactMatches[0]);

  const suffixMatches = nodes.filter((n) =>
    n.id.endsWith("_" + normQuery) || n.label.toLowerCase().endsWith("." + lowerQuery));

  if (suffixMatches.length > 1) {
    return {
      ambiguous: true,
      query: queryStr,
      candidates: suffixMatches.map((n) => ({
        id: n.id, label: n.label, file: n.source_file, domain: n.domain || "Unknown",
      })),
      message: `Ambiguous symbol '${queryStr}': matched ${suffixMatches.length} different declarations. Please use a qualified name like '<Module>.<Symbol>' (e.g. '${suffixMatches[0].label}').`,
    };
  }

  const allMatches = exactMatches.length ? exactMatches : suffixMatches;
  if (!allMatches.length) {
    return { error: `Symbol or file '${queryStr}' not found in knowledge graph.` };
  }
  return runAnalysisForTarget(allMatches[0]);

  function runAnalysisForTarget(target) {
    const isHub = (inDegree.get(target.id) || 0) > hubThreshold;

    const directDependents = [];
    for (const e of incoming.get(target.id) || []) {
      if (e.relation === "calls" || e.relation === "imports" || e.relation === "references" || e.relation === "subscribes") {
        const sourceNode = nodesById.get(e.source);
        if (sourceNode && sourceNode.id !== target.id) {
          directDependents.push({
            id: sourceNode.id, label: sourceNode.label, file: sourceNode.source_file, relation: e.relation,
          });
        }
      }
    }

    const eventCascade = [];
    if (target.id.startsWith("event_")) {
      for (const sub of (incoming.get(target.id) || []).filter((e) => e.relation === "subscribes")) {
        const subNode = nodesById.get(sub.source);
        if (subNode) {
          eventCascade.push({ event: target.label, subscriber: subNode.label, file: subNode.source_file });
        }
      }
    } else {
      for (const pub of (outgoing.get(target.id) || []).filter((e) => e.relation === "publishes")) {
        const eventNode = nodesById.get(pub.target);
        const eventName = eventNode ? eventNode.label : pub.target;
        for (const sub of (incoming.get(pub.target) || []).filter((e) => e.relation === "subscribes")) {
          const subNode = nodesById.get(sub.source);
          if (subNode && subNode.id !== target.id) {
            eventCascade.push({ event: eventName, subscriber: subNode.label, file: subNode.source_file });
          }
        }
      }
    }

    const visited = new Set([target.id]);
    const tier2Impact = [];
    if (!isHub && maxDepth >= 2) {
      for (const dep of directDependents) {
        visited.add(dep.id);
        if ((inDegree.get(dep.id) || 0) > hubThreshold) continue;
        for (const se of incoming.get(dep.id) || []) {
          if ((se.relation === "calls" || se.relation === "imports") && !visited.has(se.source)) {
            visited.add(se.source);
            const secNode = nodesById.get(se.source);
            if (secNode) {
              tier2Impact.push({
                id: secNode.id, label: secNode.label, file: secNode.source_file,
                via: dep.label, relation: se.relation,
              });
            }
          }
        }
      }
    }

    const cyclePeers = (cycleMap.get(target.id) || []).map((id) => {
      const node = nodesById.get(id);
      return { id, label: node ? node.label : id, file: node ? node.source_file : "" };
    });

    return {
      target: {
        id: target.id, label: target.label, file: target.source_file,
        type: target.file_type, domain: target.domain || "Unknown",
        is_hub: isHub, in_degree: inDegree.get(target.id) || 0,
      },
      co_dependent_cycle: cyclePeers,
      direct_dependents: directDependents,
      event_cascade: eventCascade,
      indirect_tier2: tier2Impact.slice(0, 15),
      hub_suppressed: isHub,
      summary: {
        direct_count: directDependents.length,
        event_cascade_count: eventCascade.length,
        indirect_count: tier2Impact.length,
        cycle_count: cyclePeers.length,
      },
    };
  }
}
