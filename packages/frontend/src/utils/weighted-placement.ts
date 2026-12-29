import { roundOffset, type LayoutChange, type LayoutLink, type LayoutNode, type SemanticPair } from './autolayout'
import { arcPoints, arcsIntersect, boxOf, boxesOverlap, distanceToPolyline } from './layout-metrics'

interface WeightedGraph {
  nodes: readonly Pick<LayoutNode, 'id' | 'radius'>[]
  links: readonly Pick<LayoutLink, 'parentId' | 'childId'>[]
  attributionShares: readonly number[]
  semanticPairs: readonly SemanticPair[]
}

type Point = [number, number]
type Idea = { id: string; radius: number }
type Connection = { parent: Idea; child: Idea; importance: number }
type PlacedIdea = { idea: Idea; position: Point }
type PlacedConnection = ReturnType<typeof drawConnection>
type Neighbour = { other: PlacedIdea; importance: number }
type LinkedNeighbour = { connection: Connection; other: PlacedIdea }

const DIRECTIONS: Point[] = Array.from({ length: 16 }, (_, index) => {
  const radians = (index + 0.5) * Math.PI / 8
  return [Math.cos(radians), Math.sin(radians)]
})
export const WEIGHTED_PLACEMENT_SPACING = 2.8
const CLEARANCE = 2

const distance = ([x, y]: Point, [a, b]: Point) => Math.hypot(x - a, y - b)
const drawConnection = (connection: Connection, position: Point, from: Idea, other: Point) => {
  const arc = connection.child === from ? arcPoints(position, other) : arcPoints(other, position)
  return { connection, arc, box: boxOf(arc) }
}
const endpoint = (connection: Connection, idea: Idea) => connection.parent === idea || connection.child === idea
const otherIdea = (connection: Connection, idea: Idea) => connection.parent === idea ? connection.child : connection.parent
const targetSpacing = (importance: number) => WEIGHTED_PLACEMENT_SPACING + 1.5 * (1 - importance)

function scoresForPosition(
  idea: Idea, position: Point, linked: LinkedNeighbour[],
  similar: Neighbour[], placed: PlacedIdea[], arrows: PlacedConnection[], center: Point, extent: number, bestScore: number
) {
  const [x, y] = position
  for (const other of placed) {
    const gap = CLEARANCE * (idea.radius + other.idea.radius)
    if ((x - other.position[0]) ** 2 + (y - other.position[1]) ** 2 < gap ** 2) return Infinity
  }

  // Charge outward growth and also prefer closer points when the bounds stay the same.
  const reach = (distance(position, center) + idea.radius) / extent
  let cost = 0.35 * reach + 6 * Math.max(0, reach - 1)
  for (const { other, importance } of similar) {
    const gap = distance(position, other.position) / (idea.radius + other.idea.radius)
    cost += importance * Math.log1p(gap)
  }
  // All remaining terms add cost. A candidate that already loses needs no
  // additional arrow geometry checks.
  if (cost >= bestScore) return cost

  for (const arrow of arrows) {
    if (hitsCircle(arrow, position, idea.radius)) cost += 2 * arrow.connection.importance
  }
  if (cost >= bestScore) return cost
  for (const { connection, other } of linked) {
    const gap = distance(position, other.position) / (idea.radius + other.idea.radius)
    const target = targetSpacing(connection.importance)
    cost += connection.importance * (Math.max(0, target - gap) ** 2 + Math.max(0, gap - target) * 1.5)
    if (cost >= bestScore) return cost
    const trial = drawConnection(connection, position, idea, other.position)
    for (const node of placed) {
      if (node !== other && hitsCircle(trial, node.position, node.idea.radius)) cost += 2 * connection.importance
    }
    if (cost >= bestScore) return cost
    for (const arrow of arrows) {
      if (endpoint(arrow.connection, other.idea) || !boxesOverlap(trial.box, arrow.box)) continue
      if (arcsIntersect(trial.arc, arrow.arc) === null) continue
      cost += 2 * Math.sqrt(connection.importance * arrow.connection.importance)
      if (cost >= bestScore) return cost
    }
  }
  return cost
}

function hitsCircle({ box, arc }: Pick<PlacedConnection, 'box' | 'arc'>, position: readonly [number, number], radius: number) {
  const [x, y] = position
  return x + radius >= box.left && x - radius <= box.right && y + radius >= box.top && y - radius <= box.bottom
    && distanceToPolyline(position, arc) < radius
}

function connectionImportance({ links, attributionShares }: WeightedGraph) {
  const maxShare = new Map<string, number>()
  links.forEach(({ childId }, index) => {
    maxShare.set(childId, Math.max(maxShare.get(childId) ?? 0, attributionShares[index] ?? 0))
  })
  return links.map(({ childId }, index) => {
    // Scale against this child's strongest parent, so weak connections retain
    // some influence even where the child's own value dominates incoming flow.
    const strongest = maxShare.get(childId)!
    const proportion = strongest ? (attributionShares[index] ?? 0) / strongest : 1
    return 0.08 + 0.92 * proportion
  })
}

export function placeWeightedIdeas(snapshot: WeightedGraph) {
  const ideas: Idea[] = snapshot.nodes.map(({ id, radius }) => ({ id, radius }))
  const byId = new Map(ideas.map(idea => [idea.id, idea]))
  const connections = new Map(ideas.map(idea => [idea, [] as Connection[]]))
  const importance = connectionImportance(snapshot)
  snapshot.links.forEach(({ parentId, childId }, index) => {
    const parent = byId.get(parentId), child = byId.get(childId)
    if (!parent || !child || parent === child) return
    const connection = { parent, child, importance: importance[index]! }
    connections.get(parent)!.push(connection)
    connections.get(child)!.push(connection)
  })
  const similarity = new Map(ideas.map(idea => [idea, [] as { other: Idea; importance: number }[]]))
  for (const { source, target, distance } of snapshot.semanticPairs) {
    const from = byId.get(source), to = byId.get(target)
    if (from && to && from !== to) similarity.get(from)!.push({ other: to, importance: 0.35 * Math.exp(-distance) })
  }
  for (const pairs of similarity.values()) {
    pairs.sort((a, b) => b.importance - a.importance)
    pairs.splice(3)
  }

  const placed = new Map<Idea, PlacedIdea>()
  const placedIdeas: PlacedIdea[] = []
  const arrows = new Map<Connection, PlacedConnection>()
  const neighboursOf = (idea: Idea) => {
    const linked = connections.get(idea)!.flatMap(connection => {
      const other = placed.get(otherIdea(connection, idea))
      return other ? [{ connection, other }] : []
    }).sort((a, b) => b.connection.importance - a.connection.importance)
    const similar = similarity.get(idea)!.flatMap(({ other, importance }) => {
      const position = placed.get(other)
      return position ? [{ other: position, importance }] : []
    })
    return { linked, similar }
  }
  const order = branchOrder(ideas, connections)
  for (const idea of order) {
    const { linked, similar } = neighboursOf(idea)
    const position = choosePosition(idea, linked, similar, placedIdeas, [...arrows.values()])
    const entry = { idea, position }
    placed.set(idea, entry)
    placedIdeas.push(entry)
    for (const { connection, other } of linked) arrows.set(connection, drawConnection(connection, position, idea, other.position))
  }
  // Every parent, including parents reached later in the branch order, can
  // influence the finished placement through the same candidate score.
  for (const sweep of [[...order].reverse(), order]) {
    for (const idea of sweep) {
      const { linked, similar } = neighboursOf(idea)
      const current = placed.get(idea)!
      const others = placedIdeas.filter(entry => entry !== current)
      if (others.length === 0) break
      const fixedArrows = [...arrows.values()].filter(arrow => !endpoint(arrow.connection, idea))
      const position = choosePosition(idea, linked, similar, others, fixedArrows, current.position)
      if (position === current.position) continue
      current.position = position
      for (const { connection, other } of linked) arrows.set(connection, drawConnection(connection, position, idea, other.position))
    }
  }
  return new Map(placedIdeas.map(({ idea, position }) => [idea.id, position]))
}

// Estimate the readability gain on each arrow between the opening graph and
// the independent solution. Each crossing is split between its two arrows.
function arrowCosts(
  nodes: readonly LayoutNode[], links: readonly LayoutLink[], importance: readonly number[],
  positionOf: (node: LayoutNode) => readonly [number, number]
) {
  const placed = new Map(nodes.map(node => [node.id, { radius: node.radius, position: positionOf(node) }]))
  const costs = links.map(() => 0)
  const arrows = links.flatMap((link, index) => {
    const parent = placed.get(link.parentId), child = placed.get(link.childId)
    if (!parent || !child || parent === child) return []
    const arc = arcPoints(child.position, parent.position)
    return [{ index, parent, child, arc, box: boxOf(arc), importance: importance[index]! }]
  })
  for (const [i, arrow] of arrows.entries()) {
    const { parent, child, index, importance } = arrow
    const [x, y] = parent.position
    const length = Math.hypot(x - child.position[0], y - child.position[1]) / (parent.radius + child.radius)
    let cost = 0.15 * importance * length
    for (const node of placed.values()) {
      if (node !== parent && node !== child && hitsCircle(arrow, node.position, node.radius)) cost += 2 * importance
    }
    costs[index]! += cost
    for (let j = i + 1; j < arrows.length; j++) {
      const other = arrows[j]!
      if (other.parent === parent || other.parent === child || other.child === parent || other.child === child) continue
      if (!boxesOverlap(arrow.box, other.box) || arcsIntersect(arrow.arc, other.arc) === null) continue
      const crossing = Math.sqrt(importance * other.importance)
      costs[index]! += crossing
      costs[other.index]! += crossing
    }
  }
  return costs
}

export function weightedLayoutPreview(graph: Omit<WeightedGraph, 'nodes' | 'links'> & {
  nodes: readonly LayoutNode[]
  links: readonly LayoutLink[]
}) {
  const placed = placeWeightedIdeas(graph)
  // Keep the solution in the same part of the canvas as the opening graph.
  const translation: Point = [0, 0]
  for (const { id, position } of graph.nodes) {
    const [x, y] = placed.get(id)!
    translation[0] += (position[0] - x) / graph.nodes.length
    translation[1] += (position[1] - y) / graph.nodes.length
  }
  const positions = new Map([...placed].map(([id, [x, y]]): [string, Point] =>
    [id, [x + translation[0], y + translation[1]]]))
  const importance = connectionImportance(graph)
  const before = arrowCosts(graph.nodes, graph.links, importance, node => node.position)
  const after = arrowCosts(graph.nodes, graph.links, importance, node => placed.get(node.id)!)
  const radius = new Map(graph.nodes.map(node => [node.id, node.radius]))
  const byParent = new Map<string, number>()
  const changes = graph.links.flatMap(({ editable, parentId, childId, relativePosition }, index): LayoutChange[] => {
    const parent = positions.get(parentId), child = positions.get(childId)
    if (!editable || !parent || !child || parentId === childId) return []
    const span = radius.get(parentId)! + radius.get(childId)!
    const offset = roundOffset([(child[0] - parent[0]) / span, (child[1] - parent[1]) / span])
    const shift = Math.hypot(offset[0] - relativePosition[0], offset[1] - relativePosition[1])
    if (shift === 0) return []
    const gain = before[index]! - after[index]!
    byParent.set(parentId, (byParent.get(parentId) ?? 0) + gain)
    return [{ parentId, childId, relativePosition: offset, shift, relevance: gain }]
  })
  for (const change of changes) change.relevance = byParent.get(change.parentId)!
  changes.sort((a, b) => b.relevance - a.relevance || b.shift - a.shift)
  return { positions, changes }
}

function branchOrder(ideas: Idea[], connections: Map<Idea, Connection[]>) {
  const parents = new Map<Idea, Idea>()
  const children = new Map(ideas.map(idea => [idea, [] as Idea[]]))
  const ordered = [...ideas].sort((a, b) => b.radius - a.radius)
  for (const idea of ordered) {
    const incoming = connections.get(idea)!.filter(link => link.child === idea).sort((a, b) => b.importance - a.importance || b.parent.radius - a.parent.radius)
    for (const { parent } of incoming) {
      let ancestor: Idea | undefined = parent
      while (ancestor && ancestor !== idea) ancestor = parents.get(ancestor)
      if (ancestor === idea) continue
      parents.set(idea, parent)
      children.get(parent)!.push(idea)
      break
    }
  }
  const result: Idea[] = []
  const stack = ordered.filter(idea => !parents.has(idea)).reverse()
  while (stack.length) {
    const idea = stack.pop()!
    result.push(idea)
    for (const child of children.get(idea)!.slice().reverse()) stack.push(child)
  }
  return result
}

function choosePosition(
  idea: Idea, linked: LinkedNeighbour[], similar: Neighbour[],
  placed: PlacedIdea[], arrows: PlacedConnection[], current?: Point
): Point {
  if (placed.length === 0) return [0, 0]
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const { position: [x, y], idea: { radius } } of placed) {
    const gap = CLEARANCE * (idea.radius + radius)
    left = Math.min(left, x - gap)
    right = Math.max(right, x + gap)
    top = Math.min(top, y - gap)
    bottom = Math.max(bottom, y + gap)
  }
  const center: Point = [(left + right) / 2, (top + bottom) / 2]
  const extent = Math.hypot(right - left, bottom - top) / 2
  let best: Point = center
  let bestScore = Infinity
  const tryPosition = (position: Point) => {
    const score = scoresForPosition(idea, position, linked, similar, placed, arrows, center, extent, bestScore)
    if (score < bestScore) {
      best = position
      bestScore = score
    }
  }
  const tryRing = ([x, y]: Point, radius: number) => {
    for (const [dx, dy] of DIRECTIONS) tryPosition([x + dx * radius, y + dy * radius])
  }
  // Find the first gap along each ray from the preferred point. Dense
  // neighborhoods still get nearby candidates when all fixed rings collide.
  const tryGaps = ([x, y]: Point) => {
    for (const [dirX, dirY] of DIRECTIONS) {
      const blocked: Point[] = []
      for (const other of placed) {
        const dx = other.position[0] - x
        const dy = other.position[1] - y
        const along = dx * dirX + dy * dirY
        const across = dx * dirY - dy * dirX
        const radius = CLEARANCE * (idea.radius + other.idea.radius)
        const intersect = radius ** 2 - across ** 2
        if (intersect <= 0) continue
        const half = Math.sqrt(intersect) + 1e-6 * radius
        if (along + half > 0) blocked.push([along - half, along + half])
      }
      blocked.sort((a, b) => a[0] - b[0])
      let step = 0
      for (const [start, end] of blocked) {
        if (start > step) break
        step = Math.max(step, end)
      }
      tryPosition([x + dirX * step, y + dirY * step])
    }
  }
  if (current) {
    tryPosition(current)
    tryRing(current, idea.radius)
    tryRing(current, 2 * idea.radius)
  } else if (linked.length) {
    const total = linked.reduce((sum, { connection }) => sum + connection.importance, 0)
    const centroid: Point = [0, 0]
    for (const { other, connection } of linked) {
      centroid[0] += other.position[0] * connection.importance / total
      centroid[1] += other.position[1] * connection.importance / total
    }
    tryPosition(centroid)
    tryRing(centroid, 3 * idea.radius)
    tryGaps(centroid)
    for (const { other, connection } of linked.slice(0, 3)) {
      tryRing(other.position, targetSpacing(connection.importance) * (idea.radius + other.idea.radius))
      tryRing(other.position, 4.5 * (idea.radius + other.idea.radius))
    }
  } else {
    for (const { other } of similar) tryRing(other.position, WEIGHTED_PLACEMENT_SPACING * (idea.radius + other.idea.radius))
    // Look for space inside the drawing before expanding it for an isolate.
    tryPosition(center)
    for (const fraction of [0.2, 0.4, 0.6, 0.8, 1]) tryRing(center, extent * fraction)
    tryGaps(center)
  }
  if (!Number.isFinite(bestScore)) {
    tryPosition([right + idea.radius, center[1]])
  }
  return best
}
