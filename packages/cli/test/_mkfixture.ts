// Test helper (run via bun): build a fixture db.
//   bun _mkfixture.ts lain  <path>   → a real lain exploration db
//   bun _mkfixture.ts grown <path>   → a written 3-branch exploration (for `surprise`)
//   bun _mkfixture.ts other <path>   → an unrelated sqlite db (one "peers" table)
import { Storage, Graph } from "@lain/core";
import { Database } from "bun:sqlite";

const kind = process.argv[2];
const target = process.argv[3];

if (kind === "lain") {
  const s = new Storage(target);
  new Graph(s).createExploration({
    id: "fx", name: "fixture exploration", seed: "fixture exploration",
    n: 1, m: 1, strategy: "bf", planDetail: "sentence", extension: "freeform",
  });
  s.close();
} else if (kind === "grown") {
  const s = new Storage(target);
  const g = new Graph(s);
  g.createExploration({
    id: "gx", name: "grown cities", seed: "cities that are grown",
    n: 3, m: 1, strategy: "bf", planDetail: "sentence", extension: "freeform",
  });
  s.updateNodeContent("root", "cities that are grown", "What if cities were grown from fungus instead of built?", "m", "anthropic");
  const texts: [string, string][] = [
    ["mycelium towers", "Buildings grown from fungal mycelium. The mycelium towers heal cracks and grow new rooms as the city expands."],
    ["fungal districts", "Whole districts cultivated from fungus. Mycelium networks connect buildings, so the city grows like a forest of fungal towers."],
    ["rivers as citizens", "The river gains legal personhood. Courts hear lawsuits filed on behalf of the watershed; judges appoint guardians."],
  ];
  g.createChildNodes("gx", "root", 3).forEach((k, i) => s.updateNodeContent(k.id, texts[i][0], texts[i][1], "m", "anthropic"));
  s.close();
} else {
  const d = new Database(target, { create: true });
  d.run("CREATE TABLE peers (id TEXT)");
  d.close();
}
