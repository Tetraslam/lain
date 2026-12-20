import { describe, it, expect, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { LainNode } from "@lain/shared";
import { scoreNovelty, describeNovelty, noveltyBar } from "../src/novelty.js";
import { Storage } from "../src/storage.js";
import { Graph } from "../src/graph.js";

function node(id: string, parentId: string | null, title: string, content: string, extra: Partial<LainNode> = {}): LainNode {
  return {
    id, explorationId: "exp", parentId, title, content, contentConflict: null,
    depth: id === "root" ? 0 : id.split("-").length - 1, branchIndex: Number(id.split("-").pop()) || 0,
    status: "complete", model: null, provider: null, planSummary: null, extensionData: null,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...extra,
  };
}

// A small graph where one branch clearly breaks away: three branches grow
// cities from fungus; root-3 wanders off into river personhood and courts.
const graphNodes = (): LainNode[] => [
  node("root", null, "cities that are grown", "What if cities were grown from fungus and mycelium instead of built from concrete?"),
  node("root-1", "root", "mycelium towers", "Buildings grown from fungal mycelium, cultivated over years. The mycelium towers heal cracks and grow new rooms as the city expands; residents prune corridors and feed the walls sugar."),
  node("root-2", "root", "fungal districts", "Whole districts cultivated from fungus. Mycelium networks connect buildings, so the city grows like a forest of fungal towers."),
  node("root-3", "root", "rivers as citizens", "The river gains legal personhood. Courts hear lawsuits filed on behalf of the watershed; judges appoint guardians and the river sues polluters."),
  node("root-1-1", "root-1", "self-repairing walls", "Mycelium towers repair themselves: the fungal walls heal cracks overnight and grow new rooms."),
];

describe("scoreNovelty", () => {
  it("ranks the branch that broke away first", () => {
    const r = scoreNovelty(graphNodes());
    expect(r.nodes[0].nodeId).toBe("root-3");
    expect(r.nodes[0].rank).toBe(1);
    expect(r.nodes[0].score).toBeGreaterThan(r.nodes[r.nodes.length - 1].score);
    expect(r.considered).toBe(5);
  });

  it("never ranks the root and keeps scores in 0..1", () => {
    const r = scoreNovelty(graphNodes());
    expect(r.nodes.find((n) => n.nodeId === "root")).toBeUndefined();
    expect(r.nodes).toHaveLength(4);
    for (const n of r.nodes) {
      expect(n.score).toBeGreaterThanOrEqual(0);
      expect(n.score).toBeLessThanOrEqual(1);
      expect(n.isolation).toBeGreaterThanOrEqual(0);
      expect(n.isolation).toBeLessThanOrEqual(1);
    }
  });

  it("explains a score with distinctive terms the rest of the graph never uses", () => {
    const top = scoreNovelty(graphNodes()).nodes[0];
    expect(top.distinctiveTerms.length).toBeGreaterThan(0);
    for (const t of top.distinctiveTerms) {
      expect(["rivers", "citizens", "river", "legal", "personhood", "courts", "lawsuits", "filed", "behalf",
        "watershed", "judges", "appoint", "guardians", "sues", "polluters", "hear", "gains"]).toContain(t);
    }
  });

  it("doesn't count a node's own descendants as echoes", () => {
    const r = scoreNovelty(graphNodes());
    const towers = r.nodes.find((n) => n.nodeId === "root-1")!;
    expect(towers.echo?.nodeId).not.toBe("root-1-1");
    // root-1-1's closest outside echo is its parent's sibling world, not itself
    const walls = r.nodes.find((n) => n.nodeId === "root-1-1")!;
    expect(walls.echo?.nodeId).not.toBe("root-1-1");
    expect(walls.echo).not.toBeNull();
    // a branch that shares no words with any other branch has no echo at all
    expect(r.nodes.find((n) => n.nodeId === "root-3")!.echo).toBeNull();
    expect(r.nodes.find((n) => n.nodeId === "root-3")!.isolation).toBe(1);
  });

  it("measures drift from the parent, but not from a one-line seed", () => {
    const r = scoreNovelty(graphNodes());
    const walls = r.nodes.find((n) => n.nodeId === "root-1-1")!;
    const rivers = r.nodes.find((n) => n.nodeId === "root-3")!;
    expect(walls.drift).not.toBeNull();
    expect(walls.drift!).toBeLessThan(0.8); // it mostly restates its parent
    expect(rivers.drift).toBeNull(); // the seed is too short to anchor drift
    expect(rivers.score).toBe(rivers.isolation);
  });

  it("only counts other branches as echoes (never ancestors)", () => {
    const walls = scoreNovelty(graphNodes()).nodes.find((n) => n.nodeId === "root-1-1")!;
    expect(["root", "root-1", "root-1-1"]).not.toContain(walls.echo!.nodeId);
  });

  it("spreads a relative 0..1 position across the graph", () => {
    const r = scoreNovelty(graphNodes());
    expect(r.nodes[0].relative).toBe(1);
    expect(r.nodes[r.nodes.length - 1].relative).toBe(0);
  });

  it("ignores pruned and empty nodes", () => {
    const nodes = graphNodes();
    nodes.push(node("root-4", "root", "gone", "Totally unrelated quantum jellyfish opera.", { status: "pruned" }));
    nodes.push(node("root-5", "root", "pending", "", { status: "pending", content: null }));
    const r = scoreNovelty(nodes);
    expect(r.nodes.map((n) => n.nodeId)).not.toContain("root-4");
    expect(r.nodes.map((n) => n.nodeId)).not.toContain("root-5");
    expect(r.considered).toBe(5);
  });

  it("returns nothing when the graph is too small to compare", () => {
    const r = scoreNovelty(graphNodes().slice(0, 2));
    expect(r.nodes).toEqual([]);
    expect(r.considered).toBe(2);
  });

  it("is deterministic", () => {
    expect(scoreNovelty(graphNodes())).toEqual(scoreNovelty(graphNodes()));
    // order of input doesn't change the ranking
    expect(scoreNovelty(graphNodes().reverse()).nodes.map((n) => n.nodeId))
      .toEqual(scoreNovelty(graphNodes()).nodes.map((n) => n.nodeId));
  });

  it("works on a real exploration db", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lain-novelty-"));
    try {
      const s = new Storage(path.join(dir, "t.db"));
      const g = new Graph(s);
      g.createExploration({ id: "exp", name: "grown cities", seed: "cities that are grown", n: 3, m: 1, strategy: "bf", planDetail: "sentence", extension: "freeform" });
      s.updateNodeContent("root", "cities that are grown", graphNodes()[0].content!, "m", "anthropic");
      const kids = g.createChildNodes("exp", "root", 3);
      const src = graphNodes().slice(1, 4);
      kids.forEach((k, i) => s.updateNodeContent(k.id, src[i].title!, src[i].content!, "m", "anthropic"));
      const r = scoreNovelty(g.getAllNodes("exp"));
      s.close();
      expect(r.nodes[0].nodeId).toBe("root-3");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("novelty helpers", () => {
  it("describes a node in one line", () => {
    const r = scoreNovelty(graphNodes());
    expect(describeNovelty(r.nodes[0])).toContain("only here:");
    const walls = describeNovelty(r.nodes.find((n) => n.nodeId === "root-1-1")!);
    expect(walls).toContain("closest echo:");
    expect(walls).toContain("drift");
  });

  it("draws a fixed-width bar", () => {
    expect(noveltyBar(0)).toBe("░░░░░░░░░░");
    expect(noveltyBar(1)).toBe("██████████");
    expect(noveltyBar(0.54)).toBe("█████░░░░░");
    expect(noveltyBar(0.5, 4)).toHaveLength(4);
  });
});
