import { shortIds } from "./id-prefixes.js";
import { singleLine, treeOptions, treeProperties, treeResult, treeRows } from "./tree.js";
import type { ToolDefinition } from "./types.js";

export const phaseTreeTool: ToolDefinition = {
  name: "get_phase_tree",
  description: "Ordered phases. [n] direct commitments, (+n phases) collapsed children. Drill down by short ID.",
  inputSchema: {
    type: "object",
    properties: {
      ...treeProperties,
      phaseId: { type: ["string", "null"], description: "Subtree root" },
      includeIdeas: { type: "boolean", description: "Show committed titles" },
    },
    required: ["space"],
  },
  handler: async (args, client) => {
    const options = treeOptions(args);
    const { space } = options;
    const { phaseId, includeIdeas = false } = args;
    if (typeof includeIdeas !== "boolean") throw new Error("includeIdeas must be boolean");
    const index = await client.phase.treeIndex.query({ space, includeIdeas });
    const nodes = new Map(index.nodes.map(node => [node.id, node]));
    if (phaseId != null && (typeof phaseId !== "string" || !nodes.has(phaseId))) {
      throw new Error(`Phase not found: ${phaseId}`);
    }
    const roots = phaseId == null ? index.roots : [phaseId];
    const { rows, truncated } = treeRows(nodes, roots, options);
    const ideaIds = [...new Set(rows.filter(r => r.detail).map(r => r.id))];
    const ideas = ideaIds.length ? await client.idea.getMany.query({ space, ideaIds }) : [];
    const titles = new Map(ideas.map(idea => [idea.id, singleLine(idea.text)]));
    const short = await shortIds(client, space, rows.filter(r => !r.detail).map(r => r.id));
    const lines = rows.map(({ id, indent, detail, hidden }) => {
      if (detail) return `${indent}- ${titles.get(id) ?? "(missing idea)"}`;
      const { count, title } = nodes.get(id)!;
      const more = hidden ? ` (+${hidden} phase${hidden === 1 ? "" : "s"})` : "";
      return `${indent}${short(id)}  ${singleLine(title)}${count ? ` [${count}]` : ""}${more}`;
    });
    return treeResult(lines, truncated, options.needle ? "No matching phases." : "No phases.");
  },
};
