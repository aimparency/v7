import assert from "node:assert/strict";
import { test } from "node:test";
import { treeOptions, treeRows } from "../tools/tree.js";
import { shortIds } from "../tools/id-prefixes.js";
import { availableTools, toolForSpace } from "../tools/index.js";

test("the MCP catalog stays within the serialized size budget", () => {
  for (const space of [undefined, "/home/felix/life"]) {
    const tools = availableTools(false).map(tool => toolForSpace(tool, space));
    const bytes = Buffer.byteLength(JSON.stringify(tools));
    assert.ok(bytes <= 38000, `Catalog is ${bytes} bytes. Measure token cost before raising the budget.`);
  }
});

test("tree search terminates on cycles and normalizes titles", () => {
  const nodes = new Map([
    ["a", { id: "a", title: "parent", children: ["b"] }],
    ["b", { id: "b", title: "two\nwords", children: ["a"] }],
  ]);
  const options = treeOptions({ space: "s", query: "Two words" });
  const { rows } = treeRows(nodes, ["a"], options);
  assert.deepEqual(rows.map(row => row.id), ["a", "b", "a"]);
  assert.ok(rows[2].reference);
  assert.equal(treeRows(nodes, ["a"], { ...options, limit: 1 }).rows.length, 0);
});

test("short IDs extend across collisions and batch lookups", async () => {
  const ids = Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(8, "0") + "-abcd-4000-8000-000000000000");
  const batches: number[] = [];
  const query = async ({ prefixes }: { prefixes: string[] }) => {
    batches.push(prefixes.length);
    return { [ids[0].slice(0, 8)]: [ids[0], ids[0].replace("abcd", "abce")] };
  };
  const short = await shortIds({ space: { idsBeginningWith: { query } } } as any, "s", ids);
  assert.deepEqual(batches, [100, 1]);
  assert.equal(short(ids[0]), "00000000-abcd");
  assert.equal(short(ids[1]), "00000001");
});

test("a shorter path to an expanded idea reveals deeper descendants in either sibling order", () => {
  for (const children of [["via", "shared"], ["shared", "via"]]) {
    const nodes = new Map([
      ["root", { id: "root", title: "root", children }],
      ["via", { id: "via", title: "via", children: ["shared"] }],
      ["shared", { id: "shared", title: "shared", children: ["child"] }],
      ["child", { id: "child", title: "child", children: ["leaf"] }],
      ["leaf", { id: "leaf", title: "leaf", children: [] }],
    ]);
    const { rows } = treeRows(nodes, ["root"], treeOptions({ space: "s", depth: 4 }));
    assert.deepEqual(rows.filter(row => row.id === "leaf").map(row => row.indent), ["      "]);
  }
});
