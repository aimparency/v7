import { SPACE_TOOL_PROPERTY } from "../constants.js";

export const treeProperties = {
  space: SPACE_TOOL_PROPERTY,
  query: { type: "string", description: "Title substring and ancestor paths. Searches all levels unless depth is set." },
  depth: { type: "integer", minimum: 1, description: "Levels including root. Default 3 when browsing." },
  maxLines: { type: "integer", minimum: 1, default: 1000 },
};

export const singleLine = (text: string) => text.replace(/\s+/g, " ").trim();

function positiveInteger(value: unknown, name: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

export function treeOptions({ space, query = "", depth, maxLines = 1000 }: Record<string, unknown>) {
  if (typeof space !== "string") throw new Error("space is required");
  if (typeof query !== "string") throw new Error("query must be a string");
  const needle = singleLine(query).toLowerCase();
  return {
    space, needle,
    levels: depth === undefined && needle ? Infinity : positiveInteger(depth === undefined ? 3 : depth, "depth"),
    limit: positiveInteger(maxLines, "maxLines"),
  };
}

export type TreeNode = { id: string; title: string; children: string[]; details?: string[] };
type Row = { indent: string; id: string; hidden: number; reference?: boolean; detail?: boolean };

// Follow reverse edges from matches, then render only those paths in sibling order.
function matchingPaths(nodes: Map<string, TreeNode>, needle: string) {
  const parents = new Map<string, string[]>();
  const pending: string[] = [];
  for (const node of nodes.values()) {
    if (singleLine(node.title).toLowerCase().includes(needle)) pending.push(node.id);
    for (const child of node.children) {
      const ids = parents.get(child) ?? [];
      ids.push(node.id);
      parents.set(child, ids);
    }
  }
  const keep = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (keep.has(id)) continue;
    keep.add(id);
    for (const parent of parents.get(id) ?? []) pending.push(parent);
  }
  return keep;
}

export function treeRows(nodes: Map<string, TreeNode>, roots: string[], { needle, levels, limit }: ReturnType<typeof treeOptions>) {
  const keep = needle ? matchingPaths(nodes, needle) : undefined;
  const visible = (id: string) => nodes.has(id) && (!keep || keep.has(id));
  const stack = roots.filter(visible).reverse().map(id => ({ id, level: 1 }));
  const rows: Row[] = [];
  const expanded = new Map<string, number>();
  while (stack.length && rows.length <= limit) {
    const { id, level } = stack.pop()!;
    const node = nodes.get(id)!;
    const indent = "  ".repeat(level - 1);
    // Revisit a shared branch only when this path can reveal more levels.
    const remaining = levels - level;
    if ((expanded.get(id) ?? -1) >= remaining) {
      rows.push({ id, indent, reference: true, hidden: 0 });
      continue;
    }
    const children = node.children.filter(visible);
    expanded.set(id, children.length ? remaining : Infinity);
    rows.push({ id, indent, hidden: level === levels ? children.length : 0 });
    for (const detail of node.details ?? []) {
      if (rows.length > limit) break;
      rows.push({ id: detail, indent: indent + "  ", detail: true, hidden: 0 });
    }
    if (level < levels) {
      for (const child of children.reverse()) stack.push({ id: child, level: level + 1 });
    }
  }
  const truncated = rows.length > limit;
  if (truncated) rows.length = limit - 1;
  return { rows, truncated };
}

export function treeResult(lines: string[], truncated: boolean, empty: string) {
  if (truncated) lines.push("… truncated (increase maxLines or select a subtree)");
  return { content: [{ type: "text" as const, text: lines.join("\n") || empty }] };
}
