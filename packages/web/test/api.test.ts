// Integration tests for the web API — the HTTP surface of config, tools, and
// MCP. The server is spawned in a sandboxed HOME (it captures ~/.config/lain at
// import) against a temp workspace holding a fixture .db, so these verify the
// real read/write paths without touching the developer's config.
import { test, expect, beforeAll, afterAll } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Storage, Graph } from "@lain/core";

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/server/index.ts");

let home: string;
let work: string;
let proc: ReturnType<typeof Bun.spawn>;
let base: string;

const api = (p: string, init?: RequestInit) => fetch(`${base}${p}`, init);
const putJson = (p: string, body: unknown) =>
  api(p, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const postJson = (p: string, body: unknown) =>
  api(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "lain-api-home-"));
  work = fs.mkdtempSync(path.join(os.tmpdir(), "lain-api-work-"));
  const s = new Storage(path.join(work, "fixture.db"));
  const g = new Graph(s);
  g.createExploration({
    id: "apifix01", name: "api fixture exploration", seed: "seed",
    n: 1, m: 1, strategy: "bf", planDetail: "sentence", extension: "freeform",
  });
  // Complete the single expected child so the tree is full → resume is a no-op.
  const child = g.createChildNodes("apifix01", "root", 1)[0];
  s.updateNodeContent(child.id, "Child", "Child content.", "manual", "manual");
  s.close();

  // A written 3-branch exploration where one branch clearly breaks away.
  const gs = new Storage(path.join(work, "grown.db"));
  const gg = new Graph(gs);
  gg.createExploration({
    id: "grown01", name: "grown cities", seed: "cities that are grown",
    n: 3, m: 1, strategy: "bf", planDetail: "sentence", extension: "freeform",
  });
  const texts: [string, string][] = [
    ["mycelium towers", "Buildings grown from fungal mycelium. The mycelium towers heal cracks and grow new rooms as the city expands."],
    ["fungal districts", "Whole districts cultivated from fungus. Mycelium networks connect buildings, so the city grows like a forest of fungal towers."],
    ["rivers as citizens", "The river gains legal personhood. Courts hear lawsuits filed on behalf of the watershed; judges appoint guardians."],
  ];
  gs.updateNodeContent("root", "cities that are grown", "What if cities were grown from fungus?", "manual", "manual");
  gg.createChildNodes("grown01", "root", 3).forEach((k, i) => gs.updateNodeContent(k.id, texts[i][0], texts[i][1], "manual", "manual"));
  gs.close();

  const port = 3700 + Math.floor(Math.random() * 500);
  base = `http://localhost:${port}`;
  proc = Bun.spawn(["bun", SERVER], {
    // Dummy key so makeAgent() constructs (resume with 0 pending never calls it).
    env: { ...process.env, HOME: home, LAIN_PORT: String(port), LAIN_CWD: work, AWS_BEARER_TOKEN_BEDROCK: "test-dummy" },
    stdout: "ignore", stderr: "ignore",
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { if ((await api("/api/explorations")).ok) break; } catch {}
    await Bun.sleep(200);
  }
});

afterAll(() => {
  proc?.kill();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
});

const globalConfig = () => JSON.parse(fs.readFileSync(path.join(home, ".config/lain/config.json"), "utf-8"));
const globalCreds = () => JSON.parse(fs.readFileSync(path.join(home, ".config/lain/credentials.json"), "utf-8"));
const fieldValue = (view: any, key: string) => view.fields.find((f: any) => f.key === key);

test("GET /api/explorations discovers the workspace db", async () => {
  const dbs = await (await api("/api/explorations")).json();
  const fixture = dbs.find((d: any) => d.name === "fixture.db");
  expect(fixture).toBeTruthy();
  expect(fixture.explorations[0].name).toBe("api fixture exploration");
});

test("GET /api/config returns the schema view + sandboxed paths", async () => {
  const view = await (await api("/api/config")).json();
  expect(Array.isArray(view.fields)).toBe(true);
  expect(Array.isArray(view.sections)).toBe(true);
  expect(view.paths.global).toBe(path.join(home, ".config/lain/config.json"));
});

test("PUT /api/config persists a value and reflects it on read", async () => {
  const res = await (await putJson("/api/config", { updates: [{ key: "defaultModel", value: "web-set-model" }], scope: "global" })).json();
  expect(res.applied).toContain("defaultModel");
  expect(res.errors.length).toBe(0);
  expect(globalConfig().defaultModel).toBe("web-set-model");
  expect(fieldValue(await (await api("/api/config")).json(), "defaultModel").value).toBe("web-set-model");
});

test("PUT /api/config routes secrets to credentials + redacts on read", async () => {
  await putJson("/api/config", { updates: [{ key: "credentials.openai.apiKey", value: "sk-web-secret" }] });
  expect(globalCreds().openai.apiKey).toBe("sk-web-secret");
  const field = fieldValue(await (await api("/api/config")).json(), "credentials.openai.apiKey");
  expect(field.isSet).toBe(true);
  expect(field.value).toBe(""); // never leaked over the wire
});

test("PUT /api/config rejects invalid values", async () => {
  const res = await (await putJson("/api/config", { updates: [{ key: "defaultProvider", value: "not-a-provider" }] })).json();
  expect(res.errors.length).toBeGreaterThan(0);
  expect(res.applied).not.toContain("defaultProvider");
});

test("GET /api/tools returns a catalog + selection", async () => {
  const t = await (await api("/api/tools")).json();
  expect(Array.isArray(t.catalog?.groups ?? t.catalog)).toBe(true);
  expect(t.selection).toBeTruthy();
});

test("POST /api/resume is a no-op when nothing is pending", async () => {
  const res = await (await postJson("/api/resume", { dbFile: "fixture.db" })).json();
  expect(res.ok).toBe(true);
  expect(res.resumed).toBe(0);
  expect(res.pending).toBe(0);
});

test("GET /api/mission returns null contract when none set", async () => {
  const res = await (await api("/api/mission/fixture.db")).json();
  expect(res.mission).toBeNull();
  expect(res.report).toBeNull();
});

test("GET /api/novelty ranks the branch that broke away first", async () => {
  const res = await (await api("/api/novelty/grown.db")).json();
  expect(res.considered).toBe(4);
  expect(res.nodes).toHaveLength(3);
  expect(res.nodes[0]).toMatchObject({ nodeId: "root-3", rank: 1, relative: 1 });
  expect(res.nodes[0].distinctiveTerms.length).toBeGreaterThan(0);
});

test("GET /api/novelty is empty for a graph too small to compare", async () => {
  const res = await (await api("/api/novelty/fixture.db")).json();
  expect(res.nodes).toEqual([]);
});

test("GET /api/novelty rejects paths outside the workspace", async () => {
  const res = await api(`/api/novelty/${encodeURIComponent("../../etc/passwd.db")}`);
  expect(res.status).toBe(400);
});

test("POST /api/export format=canvas writes a .canvas file", async () => {
  const res = await (await postJson("/api/export", { dbFile: "fixture.db", format: "canvas" })).json();
  expect(res.ok).toBe(true);
  expect(typeof res.canvasPath).toBe("string");
  expect(fs.existsSync(res.canvasPath)).toBe(true);
  expect(res.canvasPath.endsWith(".canvas")).toBe(true);
});

test("POST/GET/DELETE /api/mcp manages servers", async () => {
  // Refused-fast localhost URL so the probe fails immediately (no network wait).
  const add = await (await postJson("/api/mcp", { name: "probe-test", url: "http://127.0.0.1:1/mcp" })).json();
  expect(add.server).toBe("probe-test");
  expect(globalConfig().mcpServers["probe-test"].url).toBe("http://127.0.0.1:1/mcp");

  const list = await (await api("/api/mcp")).json();
  expect(list.servers["probe-test"]).toBeTruthy();

  await api("/api/mcp", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "probe-test" }) });
  const after = await (await api("/api/mcp")).json();
  expect(after.servers["probe-test"]).toBeUndefined();
});
