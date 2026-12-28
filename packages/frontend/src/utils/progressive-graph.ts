type Node = { id: string; isRepo?: boolean; linked?: boolean; space?: string; unreadable?: string }
type Edge = { source: string; target: string }

// Graph edges point from supporting child to parent. Index only local ideas.
// Keep a shortest path for selections made outside the canvas.
export function indexBranches(nodes: Node[], links: Edge[]) {
  const local = nodes.filter(n => !n.isRepo && !n.linked && !n.space && !n.unreadable)
  const children = new Map(local.map(n => [n.id, new Set<string>()]))
  const hasParent = new Set<string>()
  for (const { source, target } of links) {
    if (!children.has(source) || !children.has(target)) continue
    children.get(target)!.add(source)
    hasParent.add(source)
  }
  const roots = [...children.keys()].filter(id => !hasParent.has(id))
  const parent = new Map<string, string>()
  const queue = [...roots]
  const seen = new Set(queue)
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!
    for (const child of children.get(id)!) {
      if (seen.has(child)) continue
      seen.add(child)
      parent.set(child, id)
      queue.push(child)
    }
  }
  // Never hide components without a root (cycles and their descendants).
  for (const id of children.keys()) if (!seen.has(id)) roots.push(id)
  return { roots, children, parent }
}

export function visibleBranches(index: ReturnType<typeof indexBranches>, steps: number,
  overrides: Record<string, boolean>, selected: string | null): { visible: Set<string>; open: Set<string>; hidden: Map<string, number> } {
  const queue = index.roots.map(id => ({ id, left: steps }))
  const reach = new Map<string, number>()
  const open = new Set<string>()
  for (let i = 0; i < queue.length; i++) {
    const { id, left } = queue[i]!
    const remaining = overrides[id] === true ? steps : overrides[id] === false ? 0 : left
    if ((reach.get(id) ?? -1) >= remaining) continue
    reach.set(id, remaining)
    if (!remaining) continue
    open.add(id)
    for (const child of index.children.get(id)!) queue.push({ id: child, left: remaining - 1 })
  }
  // An external selection can be behind a collapsed branch. Temporarily
  // open its shortest path only when no visible path already reaches it.
  if (selected && index.children.has(selected) && !reach.has(selected)) {
    const reveal = { ...overrides }
    for (let id = index.parent.get(selected); id; id = index.parent.get(id)) reveal[id] = true
    return visibleBranches(index, steps, reveal, null)
  }
  const hidden = new Map<string, number>()
  for (const id of reach.keys()) {
    let count = 0
    for (const child of index.children.get(id)!) if (!reach.has(child)) count++
    if (count) hidden.set(id, count)
  }
  return { visible: new Set(reach.keys()), open, hidden }
}
