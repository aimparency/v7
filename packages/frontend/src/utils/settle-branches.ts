import { surfaceMovementShares } from './graph-forces'
import type { T as Point } from './vec2'

type Node = { id: string; pos: Point; renderPos: Point; r: number }
type Link = { source: Node; target: Node; relativePosition: Point; forceWeight: number }

export const OUTER_MARGIN_FACTOR = 2
export const FLOW_FORCE = 0.5
export const GLOBAL_FORCE = 0.14

// Seed breadth-first so a child's position never depends on file order.
// Existing nodes act as fixed obstacles throughout this short pre-render pass.
export function settleBranches(nodes: Node[], links: Link[], added: Set<string>,
  selected: string | null, budgetMs = 30) {
  const deadline = performance.now() + budgetMs
  const queue = nodes.filter(n => !added.has(n.id))
  const selectedIndex = queue.findIndex(n => n.id === selected)
  if (selectedIndex > 0) queue.unshift(...queue.splice(selectedIndex, 1))
  const children = new Map<Node, Link[]>()
  for (const link of links) {
    if (!added.has(link.source.id)) continue
    const list = children.get(link.target) ?? []
    list.push(link)
    children.set(link.target, list)
  }
  const moving = new Map<Node, Point>()
  for (const parent of queue) {
    const siblings = children.get(parent)
    if (!siblings) continue
    for (const [i, link] of siblings.entries()) {
      const child = link.source
      if (moving.has(child)) continue
      const sum = parent.r + child.r
      const [x, y] = link.relativePosition
      const length = Math.hypot(x, y)
      // Keep a saved direction, but discard stale absolute distances.
      const angle = length ? Math.atan2(y, x) : Math.atan2(child.pos[1] - parent.pos[1], child.pos[0] - parent.pos[0])
      const theta = angle + (length ? 0 : i * 2.399963229728653)
      const distance = sum * Math.max(1.6, Math.min(3, length))
      child.pos[0] = parent.pos[0] + distance * Math.cos(theta)
      child.pos[1] = parent.pos[1] + distance * Math.sin(theta)
      moving.set(child, [0, 0])
      queue.push(child)
    }
  }
  if (!moving.size) return 0
  const springs = links.filter(l => moving.has(l.source) || moving.has(l.target)).map(link => ({
    ...link, movement: surfaceMovementShares(link.source.r, link.target.r)
  }))
  let steps = 0
  // Only commit complete steps. Check inside the collision pass as a single
  // large fan-out can exceed the budget even on the first step.
  simulate: for (; steps < 180 && performance.now() < deadline; steps++) {
    for (const shift of moving.values()) shift[0] = shift[1] = 0
    for (const { source, target, relativePosition, movement, forceWeight } of springs) {
      const a = moving.get(source)
      const b = moving.get(target)
      for (let k = 0; k < 2; k++) {
        const d = (target.pos[k]! + relativePosition[k]! * (source.r + target.r) - source.pos[k]!) * forceWeight * FLOW_FORCE
        if (a) a[k]! += d * movement.from
        if (b) b[k]! -= d * movement.into
      }
    }
    let largest = 0
    for (const [node, shift] of moving) {
      if (performance.now() >= deadline) break simulate
      for (const other of nodes) {
        if (node === other) continue
        const sum = node.r + other.r
        const dx = node.pos[0] - other.pos[0]
        if (Math.abs(dx) >= OUTER_MARGIN_FACTOR * sum) continue
        const dy = node.pos[1] - other.pos[1]
        const ratio = Math.sqrt(dx * dx + dy * dy) / sum
        if (ratio >= OUTER_MARGIN_FACTOR) continue
        const correction = (OUTER_MARGIN_FACTOR - ratio + Math.max(0, 1 - ratio))
          * surfaceMovementShares(node.r, other.r).from
        shift[0] += (ratio ? dx : node.id < other.id ? sum : -sum) * correction
        shift[1] += dy * correction
      }
      largest = Math.max(largest, Math.abs(shift[0]), Math.abs(shift[1]))
    }
    if (largest * GLOBAL_FORCE < 0.01) break
    for (const [node, shift] of moving) {
      const scale = Math.min(GLOBAL_FORCE, node.r / largest)
      node.pos[0] += shift[0] * scale
      node.pos[1] += shift[1] * scale
    }
  }
  for (const node of moving.keys()) {
    node.renderPos[0] = node.pos[0]
    node.renderPos[1] = node.pos[1]
  }
  return steps
}
