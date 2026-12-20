// Novelty — which nodes actually went somewhere new?
//
// A big graph is mostly elaboration: children restate their parents, siblings
// circle the same few words. The interesting nodes are the ones that broke
// away. This scores every node against the rest of the graph, lexically and
// deterministically (TF-IDF + cosine, no model calls, no cost), so it's
// instant on any surface and stable between runs.
//
// For each node:
//   isolation  1 − similarity to its closest "echo" — the most similar node
//              in another branch. Its own lineage (ancestors + descendants) is
//              excluded: children restate their parents, so a lineage would
//              always echo itself. Drift covers that relationship instead.
//   drift      1 − similarity to its parent — how far it moved from where it
//              started. (null when the parent is too short to compare against,
//              e.g. a one-line seed.)
//   score      0.65·isolation + 0.35·drift (isolation alone when no drift).
//
// Plus the words only this node's lineage uses ("distinctive terms") and the
// echo itself, so a score always comes with a reason you can read.

import type { LainNode } from "@lain/shared";
import { tokenize } from "./corpus.js";

export interface NoveltyEcho {
  nodeId: string;
  title: string;
  /** Cosine similarity 0..1. */
  similarity: number;
}

export interface NodeNovelty {
  nodeId: string;
  title: string;
  depth: number;
  /** 1-based rank, 1 = most surprising. */
  rank: number;
  /** 0..1, higher = more surprising. */
  score: number;
  /**
   * 0..1 position within this graph's own range (lowest → 0, highest → 1).
   * Long-form model prose rarely shares exact vocabulary, so absolute scores
   * bunch up; this is what bars and heat use.
   */
  relative: number;
  isolation: number;
  drift: number | null;
  /** The most similar node in another branch (outside its lineage). */
  echo: NoveltyEcho | null;
  /** Words this node (and its subtree) uses that the rest of the graph doesn't. */
  distinctiveTerms: string[];
}

export interface NoveltyReport {
  /** Ranked, most surprising first. The root is never ranked. */
  nodes: NodeNovelty[];
  /** Number of nodes with text that took part in scoring (root included). */
  considered: number;
  mean: number;
}

export const NOVELTY_WEIGHTS = { isolation: 0.65, drift: 0.35 } as const;

/** Fewer than this many scorable nodes and there's nothing to compare against. */
const MIN_NODES = 3;

/** A parent with fewer distinct terms than this (a one-line seed) can't anchor drift. */
const MIN_PARENT_TERMS = 12;

// Words that carry no direction: tokenize() already drops the very common
// ones; these are the next layer that would otherwise dominate short nodes.
const EXTRA_STOPWORDS = new Set(
  (
    "not can will would could should may might must also than then them they their there " +
    "this what which who whom whose when where why how all any each every both few more most " +
    "other some such only own same so too very just one two into over under about after before " +
    "between through during without within while because if else our ours we you your yours he " +
    "she his her him its itself has have had having do does did doing done get gets got make " +
    "makes made like even still yet much many new way ways thing things something rather " +
    "instead whether become becomes became being us me my mine i up down out off again further " +
    "once here now no nor against per via let lets"
  ).split(" ")
);

function terms(text: string): string[] {
  return tokenize(text).filter((t) => !EXTRA_STOPWORDS.has(t) && !/^\d+$/.test(t));
}

/** Plain-ish text for a node: markdown links, urls and footnote markers dropped. */
function nodeText(n: LainNode): string {
  const body = (n.content ?? "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[(\d+)\]/g, " ")
    .replace(/[#*_>`~|-]+/g, " ");
  return [n.title ?? "", n.planSummary ?? "", body].join("\n");
}

type Vec = Map<string, number>;

function cosine(a: Vec, b: Vec): number {
  // Both vectors are L2-normalised, so the dot product is the cosine.
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [t, w] of small) {
    const v = big.get(t);
    if (v !== undefined) dot += w * v;
  }
  return Math.max(0, Math.min(1, dot));
}

const round = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Score every live node in an exploration. Pure: takes nodes, returns a
 * ranked report. Pruned nodes and nodes without text are ignored.
 */
export function scoreNovelty(allNodes: LainNode[], opts: { termLimit?: number } = {}): NoveltyReport {
  const termLimit = opts.termLimit ?? 5;
  const live = allNodes.filter((n) => n.status !== "pruned" && (n.content ?? "").trim().length > 0);
  if (live.length < MIN_NODES) return { nodes: [], considered: live.length, mean: 0 };

  // ---- term frequencies + document frequencies ----
  const tfs = new Map<string, Map<string, number>>();
  const df = new Map<string, number>();
  for (const n of live) {
    const tf = new Map<string, number>();
    for (const t of terms(nodeText(n))) tf.set(t, (tf.get(t) ?? 0) + 1);
    tfs.set(n.id, tf);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }

  // ---- TF-IDF vectors (sublinear tf, smoothed idf, L2-normalised) ----
  const N = live.length;
  const idf = (t: string) => Math.log((N + 1) / ((df.get(t) ?? 0) + 1)) + 1;
  const vecs = new Map<string, Vec>();
  for (const n of live) {
    const v: Vec = new Map();
    let norm = 0;
    for (const [t, c] of tfs.get(n.id)!) {
      const w = (1 + Math.log(c)) * idf(t);
      v.set(t, w);
      norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, w] of v) v.set(t, w / norm);
    vecs.set(n.id, v);
  }

  // ---- lineage (ancestors + descendants never count as echoes) ----
  const parentOf = new Map(allNodes.map((n) => [n.id, n.parentId] as const));
  const childrenOf = new Map<string, string[]>();
  for (const n of allNodes) {
    if (!n.parentId) continue;
    const list = childrenOf.get(n.parentId) ?? [];
    list.push(n.id);
    childrenOf.set(n.parentId, list);
  }
  const subtreeOf = (id: string): Set<string> => {
    const out = new Set<string>([id]);
    const stack = [id];
    while (stack.length) {
      for (const c of childrenOf.get(stack.pop()!) ?? []) {
        if (!out.has(c)) { out.add(c); stack.push(c); }
      }
    }
    return out;
  };

  const scored: Omit<NodeNovelty, "rank" | "relative">[] = [];

  const termCount = (id: string) => tfs.get(id)?.size ?? 0;

  for (const n of live) {
    if (!n.parentId) continue; // the seed is the reference point, not a contender
    const own = subtreeOf(n.id);
    const lineage = new Set(own);
    for (let p: string | null = n.parentId; p; p = parentOf.get(p) ?? null) lineage.add(p);
    const v = vecs.get(n.id)!;

    // Closest echo in another branch.
    let echo: NoveltyEcho | null = null;
    for (const other of live) {
      if (lineage.has(other.id)) continue;
      const sim = cosine(v, vecs.get(other.id)!);
      if (!echo || sim > echo.similarity) echo = { nodeId: other.id, title: other.title || other.id, similarity: sim };
    }
    if (echo && echo.similarity < 0.005) echo = null; // nothing elsewhere shares a word
    const isolation = echo ? 1 - echo.similarity : 1;

    const parentVec = termCount(n.parentId) >= MIN_PARENT_TERMS ? vecs.get(n.parentId) : undefined;
    const drift = parentVec ? 1 - cosine(v, parentVec) : null;

    const score = drift === null
      ? isolation
      : NOVELTY_WEIGHTS.isolation * isolation + NOVELTY_WEIGHTS.drift * drift;

    // Distinctive terms: used in this subtree, rare (ideally absent) outside it.
    const outsideDf = (t: string) => {
      let inside = 0;
      for (const id of own) if (tfs.get(id)?.has(t)) inside++;
      return (df.get(t) ?? 0) - inside;
    };
    const distinctiveTerms = [...v.entries()]
      .filter(([t]) => t.length >= 4)
      .map(([t, w]) => ({ t, w, out: outsideDf(t) }))
      .filter((x) => x.out <= Math.max(0, Math.floor((N - own.size) * 0.1)))
      .sort((a, b) => a.out - b.out || b.w - a.w || a.t.localeCompare(b.t))
      .slice(0, termLimit)
      .map((x) => x.t);

    scored.push({
      nodeId: n.id,
      title: n.title || n.id,
      depth: n.depth,
      score: round(score),
      isolation: round(isolation),
      drift: drift === null ? null : round(drift),
      echo: echo ? { ...echo, similarity: round(echo.similarity) } : null,
      distinctiveTerms,
    });
  }

  scored.sort((a, b) => b.score - a.score || a.nodeId.localeCompare(b.nodeId));
  const hi = scored[0]?.score ?? 0;
  const lo = scored[scored.length - 1]?.score ?? 0;
  const nodes = scored.map((s, i) => ({
    ...s,
    rank: i + 1,
    relative: hi > lo ? round((s.score - lo) / (hi - lo)) : 1,
  }));
  const mean = nodes.length ? round(nodes.reduce((a, s) => a + s.score, 0) / nodes.length) : 0;
  return { nodes, considered: N, mean };
}

/** A compact one-line reason, shared by every surface. */
export function describeNovelty(n: NodeNovelty): string {
  const parts: string[] = [];
  if (n.distinctiveTerms.length) parts.push(`only here: ${n.distinctiveTerms.join(", ")}`);
  if (n.echo) parts.push(`closest echo: ${n.echo.title} (${Math.round(n.echo.similarity * 100)}%)`);
  if (n.drift !== null) parts.push(`drift ${Math.round(n.drift * 100)}%`);
  return parts.join(" · ");
}

/** Fixed-width bar for terminals, e.g. "███████░░░". */
export function noveltyBar(score: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(score * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}
