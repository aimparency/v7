import { shortIds } from "./id-prefixes.js";
import { singleLine, treeOptions, treeProperties, treeResult, treeRows } from "./tree.js";
import type { ToolDefinition } from "./types.js";

export const ideaTreeTool: ToolDefinition = {
  name: "get_idea_tree",
  description: "Browse ideas from parents to children. ↩ marks a repeated ID, (+n) collapsed children. Drill down by short ID.",
  inputSchema: {
    type: "object",
    properties: {
      ...treeProperties,
      ideaId: { type: ["string", "null"], description: "Subtree root" },
    },
    required: ["space"],
  },
  handler: async (args, client) => {
    const options = treeOptions(args);
    const { space } = options;
    const { ideaId } = args;
    const ideas = await client.idea.treeIndex.query({ space });
    const nodes = new Map(ideas.map(idea => [idea.id, idea]));
    if (ideaId != null && (typeof ideaId !== "string" || !nodes.has(ideaId))) {
      throw new Error(`Idea not found: ${ideaId}`);
    }
    const children = new Set(ideas.flatMap(i => i.children));
    const roots = ideaId == null ? [...nodes.keys()].filter(id => !children.has(id)) : [ideaId];
    const { rows, truncated } = treeRows(nodes, roots, options);
    const short = await shortIds(client, space, rows.map(row => row.id));
    const lines = rows.map(({ id, indent, reference, hidden }) => {
      if (reference) return `${indent}↩ ${short(id)}`;
      const { title, state } = nodes.get(id)!;
      return `${indent}${short(id)}  ${state}  ${singleLine(title)}${hidden ? ` (+${hidden})` : ""}`;
    });
    return treeResult(lines, truncated, options.needle ? "No matching ideas." : "No root ideas.");
  },
};
